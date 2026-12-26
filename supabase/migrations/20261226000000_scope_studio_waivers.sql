alter table public.app_studio_waivers
  add column member_verified boolean not null default false,
  drop constraint app_studio_waivers_pkey,
  add primary key (customer_id,revision,enrollment_id,member_verified);

create function public.app_studio_waiver_for_visit(p_customer uuid,p_revision text,p_enrollment uuid,p_reuse boolean)
returns setof public.app_studio_waivers
language sql stable set search_path=public,pg_catalog as $$
  select w.* from public.app_studio_waivers w
  where w.customer_id=p_customer and w.revision=p_revision
    and (w.enrollment_id=p_enrollment or (p_reuse and w.member_verified))
  order by w.member_verified desc,(w.enrollment_id=p_enrollment) desc,w.signed_at desc,w.enrollment_id
  limit 1
$$;
revoke all on function public.app_studio_waiver_for_visit(uuid,text,uuid,boolean) from public,anon,authenticated;
grant execute on function public.app_studio_waiver_for_visit(uuid,text,uuid,boolean) to service_role;

drop function public.app_sign_studio_waiver(uuid,text,text,text);
create function public.app_sign_studio_waiver(p_enrollment uuid,p_revision text,p_name text,p_digest text,
  p_expected_customer uuid default null,p_member uuid default null)
returns void language plpgsql set search_path=public,pg_catalog as $$
declare
  item public.app_records;
  verified boolean;
begin
  select * into item from public.app_records where id=p_enrollment and kind='enrollment' for update;
  if item.id is null or item.customer_id is null or item.status not in ('payment_due','reserved','waitlisted') or
     item.hold_until<=now() or item.data->>'waiver_revision' is distinct from p_revision or
     (p_expected_customer is not null and item.customer_id<>p_expected_customer) then
    raise exception 'SCHEDULE: This waiver is unavailable.';
  end if;
  select exists(select 1 from public.app_profiles p where p.id=p_member
    and p.active and p.role='customer' and p.customer_id=item.customer_id) into verified;
  insert into public.app_studio_waivers (customer_id,revision,enrollment_id,signed_name,terms,document_hash,member_verified)
    values (item.customer_id,p_revision,item.id,p_name,item.data->>'waiver_text',p_digest,verified)
    on conflict do nothing;
  if found then
    insert into public.app_events(record_id,actor_id,type,detail)
      values(item.id,case when verified then p_member end,'waiver_signed',jsonb_build_object('revision',p_revision));
  end if;
end;
$$;
revoke all on function public.app_sign_studio_waiver(uuid,text,text,text,uuid,uuid) from public,anon,authenticated;
grant execute on function public.app_sign_studio_waiver(uuid,text,text,text,uuid,uuid) to service_role;

create or replace function public.app_studio_waivers_for_enrollments(p_ids uuid[])
returns table(enrollment_id uuid,signed_enrollment_id uuid,revision text,signed_name text,signed_at timestamptz)
language sql stable set search_path=public,pg_catalog as $$
  select enrollment.id,waiver.enrollment_id,waiver.revision,waiver.signed_name,waiver.signed_at
  from public.app_records enrollment
  cross join lateral public.app_studio_waiver_for_visit(enrollment.customer_id,enrollment.data->>'waiver_revision',
    enrollment.id,enrollment.data->>'waiver_member'=enrollment.customer_id::text) waiver
  where enrollment.kind='enrollment' and enrollment.id=any(p_ids)
$$;
