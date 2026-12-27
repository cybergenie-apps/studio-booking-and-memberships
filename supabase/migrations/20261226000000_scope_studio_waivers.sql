alter table public.app_studio_waivers
  add column member_verified boolean not null default false,
  add column session_id uuid,
  drop constraint app_studio_waivers_pkey,
  add unique nulls not distinct (customer_id,revision,enrollment_id,session_id,member_verified);

-- A legacy move could carry forward mismatched terms or no terms at all.
update public.app_records e set
  data=e.data||jsonb_build_object('waiver_revision',w.id::text||':'||w.version,'waiver_text',w.data->>'body'),
  version=e.version+1,updated_at=now()
from public.app_records s
join public.app_records w on w.id::text=s.data->>'waiver' and w.kind='waiver' and w.status='active'
where e.parent_id=s.id and s.kind='session' and e.kind='enrollment'
  and e.status in ('reserved','payment_due','waitlisted','expired')
  and split_part(e.data->>'waiver_revision',':',1) is distinct from w.id::text
  and nullif(w.data->>'body','') is not null;

-- A legacy save that could change the class or attendee always records an enrollment event.
update public.app_studio_waivers w set session_id=e.parent_id
from public.app_records e
where e.id=w.enrollment_id and e.customer_id=w.customer_id
  and e.data->>'waiver_revision'=w.revision
  and exists (
    select 1 from public.app_events signed
    where signed.record_id=e.id and signed.type='waiver_signed' and signed.created_at=w.signed_at
      and signed.detail->>'revision'=w.revision and not exists (
        select 1 from public.app_events changed
        where changed.record_id=e.id and changed.type in ('updated','status_changed') and changed.id>signed.id
          and not (changed.type='status_changed' and (
            changed.detail @> '{"origin":"waitlist_auto","from":"waitlisted"}' or
            changed.detail @> '{"origin":"schedule","to":"expired"}' or
            changed.detail @> '{"origin":"guest","to":"cancelled"}'
          ))
      )
  );

create function public.app_studio_waiver_for_visit(p_customer uuid,p_revision text,p_enrollment uuid,p_session uuid,p_reuse boolean)
returns setof public.app_studio_waivers
language sql stable set search_path=public,pg_catalog as $$
  select w.* from public.app_studio_waivers w
  where w.customer_id=p_customer and w.revision=p_revision
    and ((w.enrollment_id=p_enrollment and w.session_id=p_session) or (p_reuse and w.member_verified))
  order by w.member_verified desc,(w.enrollment_id=p_enrollment and w.session_id=p_session) desc nulls last,
    w.signed_at desc,w.enrollment_id,w.session_id
  limit 1
$$;
revoke all on function public.app_studio_waiver_for_visit(uuid,text,uuid,uuid,boolean) from public,anon,authenticated;
grant execute on function public.app_studio_waiver_for_visit(uuid,text,uuid,uuid,boolean) to service_role;

drop function public.app_sign_studio_waiver(uuid,text,text,text);
create function public.app_sign_studio_waiver(p_enrollment uuid,p_revision text,p_name text,p_digest text,
  p_version integer,p_member uuid)
returns void language plpgsql set search_path=public,pg_catalog as $$
declare
  item public.app_records;
  member_id uuid;
  visit jsonb;
begin
  select * into item from public.app_records where id=p_enrollment and kind='enrollment' for update;
  if item.id is null or item.customer_id is null or item.status not in ('payment_due','reserved','waitlisted') or
     item.hold_until<=now() or item.data->>'waiver_revision' is distinct from p_revision or
     item.version is distinct from p_version then
    raise exception 'SCHEDULE: This waiver is unavailable.';
  end if;
  select id into member_id from public.app_profiles where id=p_member
    and active and role='customer' and customer_id=item.customer_id for share;
  if p_name is null then
    if member_id is null or not exists (
      select 1 from public.app_studio_waivers where customer_id=item.customer_id and revision=p_revision and member_verified
    ) then
      raise exception 'WAIVER: A linked member waiver is unavailable.';
    end if;
  else
    insert into public.app_studio_waivers (customer_id,revision,enrollment_id,session_id,signed_name,terms,document_hash,member_verified)
      values (item.customer_id,p_revision,item.id,item.parent_id,p_name,item.data->>'waiver_text',p_digest,member_id is not null)
      on conflict do nothing;
    if found then
      insert into public.app_events(record_id,actor_id,type,detail)
        values(item.id,member_id,'waiver_signed',jsonb_build_object('revision',p_revision));
    end if;
  end if;
  visit := jsonb_build_array(item.customer_id,item.parent_id,p_revision);
  if member_id is not null and item.data->'waiver_member' is distinct from visit then
    update public.app_records set data=jsonb_set(data,'{waiver_member}',visit),version=version+1,updated_at=now()
      where id=item.id;
    if p_name is null then
      insert into public.app_events(record_id,actor_id,type,detail)
        values(item.id,member_id,'waiver_applied',jsonb_build_object('revision',p_revision));
    end if;
  end if;
end;
$$;
revoke all on function public.app_sign_studio_waiver(uuid,text,text,text,integer,uuid) from public,anon,authenticated;
grant execute on function public.app_sign_studio_waiver(uuid,text,text,text,integer,uuid) to service_role;

create function public.app_studio_waiver_history(p_customer uuid,p_ids uuid[])
returns setof public.app_studio_waivers
language sql stable set search_path=public,pg_catalog as $$
  select w.* from public.app_studio_waivers w
  where w.customer_id=p_customer and (p_ids is null or w.enrollment_id=any(p_ids))
  order by w.signed_at desc,w.enrollment_id,w.session_id,w.member_verified
  limit 500
$$;
revoke all on function public.app_studio_waiver_history(uuid,uuid[]) from public,anon,authenticated;
grant execute on function public.app_studio_waiver_history(uuid,uuid[]) to service_role;

create or replace function public.app_studio_waivers_for_enrollments(p_ids uuid[])
returns table(enrollment_id uuid,signed_enrollment_id uuid,revision text,signed_name text,signed_at timestamptz)
language sql stable set search_path=public,pg_catalog as $$
  select enrollment.id,waiver.enrollment_id,waiver.revision,waiver.signed_name,waiver.signed_at
  from public.app_records enrollment
  cross join lateral public.app_studio_waiver_for_visit(enrollment.customer_id,enrollment.data->>'waiver_revision',
    enrollment.id,enrollment.parent_id,enrollment.data->'waiver_member'=jsonb_build_array(
      enrollment.customer_id,enrollment.parent_id,enrollment.data->>'waiver_revision')) waiver
  where enrollment.kind='enrollment' and enrollment.id=any(p_ids)
$$;
