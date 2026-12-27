alter table public.app_studio_waivers
  add column member_verified boolean not null default false,
  add column session_id uuid,
  drop constraint app_studio_waivers_pkey,
  add unique nulls not distinct (customer_id,revision,enrollment_id,session_id,member_verified);

-- Repair stale terms on still-attendable legacy moves while preserving provable signed snapshots.
with ambiguous_saves as not materialized (
  select record_id,id,created_at from public.app_events
  where type in ('updated','status_changed') and not (type='status_changed' and (
    detail @> '{"origin":"waitlist_auto","from":"waitlisted"}' or
    detail @> '{"origin":"schedule","to":"expired"}' or
    detail @> '{"origin":"guest","to":"cancelled"}'
  ))
), changed_terms as (
  select e.id, w.id::text||':'||w.version as revision, w.data->>'body' as body,
    w.id::text||':'||(w.version-1) as previous_revision, w.id as waiver_id,
    s.version as class_version, s.created_at as class_created_at,
    w.created_at as waiver_created_at, w.updated_at as waiver_updated_at
  from public.app_records e
  join public.app_records s on e.parent_id=s.id and s.kind='session'
  join public.app_records w on w.id::text=s.data->>'waiver' and w.kind='waiver' and w.status='active'
  where e.kind='enrollment' and e.status in ('reserved','payment_due','waitlisted','expired')
    and e.data->>'waiver_revision' is distinct from w.id::text||':'||w.version
    and (split_part(e.data->>'waiver_revision',':',1) is distinct from w.id::text
      or exists (select 1 from ambiguous_saves changed where changed.record_id=e.id))
    and nullif(w.data->>'body','') is not null
), bound_signatures as (
  update public.app_studio_waivers w set session_id=e.parent_id
  from public.app_records e
  where e.id=w.enrollment_id and e.customer_id=w.customer_id
    and e.data->>'waiver_revision'=w.revision
    and exists (
      select 1 from public.app_events signed
      where signed.record_id=e.id and signed.type='waiver_signed' and signed.created_at=w.signed_at
        and signed.detail->>'revision'=w.revision and not exists (
          select 1 from ambiguous_saves changed
          where changed.record_id=e.id
            and (changed.id>signed.id or exists (
              select 1 from changed_terms t where t.id=e.id and not (
                -- An unedited class and one proven later waiver edit establish the signed revision.
                t.previous_revision=w.revision and t.class_version=1 and t.class_created_at<=signed.created_at
                and t.waiver_created_at<=signed.created_at and signed.created_at<t.waiver_updated_at
                and exists (
                  select 1 from ambiguous_saves edited
                  where edited.record_id=t.waiver_id and edited.id>signed.id
                    and edited.created_at=t.waiver_updated_at
                )
              )
            ))
        )
    )
  returning w.enrollment_id
)
update public.app_records e set
  data=e.data||jsonb_build_object('waiver_revision',t.revision,'waiver_text',t.body),
  version=e.version+1,updated_at=now()
from changed_terms t
where e.id=t.id and not exists (select 1 from bound_signatures b where b.enrollment_id=e.id);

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

create function public.app_studio_waiver_history(p_customer uuid,p_ids uuid[],p_location uuid)
returns setof public.app_studio_waivers
language sql stable set search_path=public,pg_catalog as $$
  select w.* from public.app_studio_waivers w
  where w.customer_id=p_customer and (p_ids is null or w.enrollment_id=any(p_ids))
    and (p_location is null or exists (
      select 1 from public.app_records s where s.id=w.session_id and s.kind='session' and s.location_id=p_location
    ))
  order by w.signed_at desc,w.enrollment_id,w.session_id,w.member_verified
  limit 500
$$;
revoke all on function public.app_studio_waiver_history(uuid,uuid[],uuid) from public,anon,authenticated;
grant execute on function public.app_studio_waiver_history(uuid,uuid[],uuid) to service_role;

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
