-- Keep the original signatures as enrollment-specific evidence. Only a
-- signature made by a linked member account can cover other visits.
alter table public.app_studio_waivers
  add column verified_member boolean not null default false,
  drop constraint app_studio_waivers_pkey,
  add primary key (customer_id,revision,enrollment_id,verified_member);

drop function public.app_sign_studio_waiver(uuid,text,text,text);
create function public.app_sign_studio_waiver(p_enrollment uuid,p_customer uuid,p_version integer,
  p_revision text,p_name text,p_digest text,p_actor uuid default null,p_portal_token_hash text default null)
returns void language plpgsql set search_path=public,pg_catalog as $$
declare
  item public.app_records;
  reusable boolean := p_actor is not null;
begin
  if p_portal_token_hash is not null then perform public.app_lock_portal_record(p_portal_token_hash,p_enrollment); end if;
  select * into item from public.app_records where id=p_enrollment and kind='enrollment' for update;
  if item.id is null or item.customer_id is null or item.customer_id is distinct from p_customer or
     item.version<>p_version or item.status not in ('payment_due','reserved','waitlisted') or
     item.hold_until<=now() or item.data->>'waiver_revision' is distinct from p_revision or
     encode(sha256(convert_to(item.data->>'waiver_text','UTF8')),'hex') is distinct from p_digest then
    raise exception 'WAIVER: This waiver changed or is no longer available.';
  end if;
  if reusable then
    perform id from public.app_profiles where id=p_actor and active and role='customer'
      and customer_id=item.customer_id for share;
    if not found then raise exception 'WAIVER: Sign in with the linked member account.'; end if;
  end if;
  insert into public.app_studio_waivers (customer_id,revision,enrollment_id,signed_name,terms,document_hash,verified_member)
    values (item.customer_id,p_revision,item.id,p_name,item.data->>'waiver_text',p_digest,reusable)
    on conflict do nothing;
  if found then
    insert into public.app_events(record_id,actor_id,type,detail)
      values(item.id,p_actor,'waiver_signed',jsonb_build_object('revision',p_revision,'verified_member',reusable));
  end if;
  if reusable and item.data->>'member_association_verified' is distinct from 'true' then
    update public.app_records set data=data || '{"member_association_verified":true}',
      version=version+1,updated_at=now() where id=item.id;
  end if;
end;
$$;
revoke all on function public.app_sign_studio_waiver(uuid,uuid,integer,text,text,text,uuid,text) from public,anon,authenticated;
grant execute on function public.app_sign_studio_waiver(uuid,uuid,integer,text,text,text,uuid,text) to service_role;

create or replace function public.app_studio_waivers_for_enrollments(p_ids uuid[])
returns table(enrollment_id uuid,signed_enrollment_id uuid,revision text,signed_name text,signed_at timestamptz)
language sql stable set search_path=public,pg_catalog as $$
  select enrollment.id,waiver.enrollment_id,waiver.revision,waiver.signed_name,waiver.signed_at
  from public.app_records enrollment
  join lateral (
    select w.* from public.app_studio_waivers w
    where w.customer_id=enrollment.customer_id and w.revision=enrollment.data->>'waiver_revision'
      and (w.enrollment_id=enrollment.id or
        (w.verified_member and enrollment.data->>'member_association_verified'='true'))
    order by (w.enrollment_id=enrollment.id) desc,w.verified_member desc,w.signed_at,w.enrollment_id
    limit 1
  ) waiver on true
  where enrollment.kind='enrollment' and enrollment.id=any(p_ids)
$$;

create function public.app_require_studio_waiver()
returns trigger language plpgsql set search_path=public,pg_catalog as $$
begin
  if new.kind<>'enrollment' or new.status not in ('checked_in','completed') then return new; end if;
  -- Existing checked-in attendance can be completed without manufacturing
  -- a new signature for the historical visit.
  if tg_op='UPDATE' and (old.status=new.status or (old.status='checked_in' and new.status='completed'))
    and old.customer_id is not distinct from new.customer_id
    and old.parent_id is not distinct from new.parent_id
    and old.data->>'waiver_revision' is not distinct from new.data->>'waiver_revision'
    and old.data->>'member_association_verified' is not distinct from new.data->>'member_association_verified'
    then return new; end if;
  if new.data->>'waiver_revision' is not null and not exists (
    select 1 from public.app_studio_waivers w
    where w.customer_id=new.customer_id and w.revision=new.data->>'waiver_revision'
      and (w.enrollment_id=new.id or
        (w.verified_member and new.data->>'member_association_verified'='true'))
  ) then raise exception 'WAIVER: A signed waiver is required before recording attendance.'; end if;
  return new;
end;
$$;
revoke all on function public.app_require_studio_waiver() from public,anon,authenticated;
grant execute on function public.app_require_studio_waiver() to service_role;
create trigger app_enrollment_attendance_waiver after insert or update on public.app_records
for each row execute function public.app_require_studio_waiver();

-- A validated pass or linked member account can identify an existing contact.
-- A guest request otherwise creates its own contact in the booking's location.
drop function public.app_create_intake(uuid,text,jsonb,jsonb,uuid[],integer,uuid,text,timestamptz);
create function public.app_create_intake(p_key uuid,p_bucket text,p_contact jsonb,p_row jsonb,
  p_resources uuid[],p_quantity integer,p_credit uuid,p_token_hash text,p_token_expires timestamptz,
  p_actor uuid default null)
returns public.app_records language plpgsql set search_path=public,pg_catalog as $$
declare
  found_record public.app_records;
  contact public.app_records;
  saved public.app_records;
  requested_member uuid := (p_row->>'customer_id')::uuid;
  site uuid := (p_row->>'location_id')::uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_bucket,42));
  select r.* into found_record from public.app_records r join public.app_intake i on r.id=i.record_id
    where i.id=p_key and i.bucket=p_bucket;
  if found_record.id is not null then
    if not exists (select 1 from public.app_portal_links where record_id=found_record.id
      and token_hash=p_token_hash and expires_at>now()) then
      raise exception 'STALE: This request link is no longer available.';
    end if;
    return found_record;
  end if;
  if (select count(*) from public.app_intake where bucket=p_bucket and created_at>now()-interval '15 min')>=12 then
    raise exception 'RATE_LIMIT: Too many recent requests. Please try again in a few minutes.';
  end if;
  if p_actor is not null then
    select c.* into contact from public.app_profiles p join public.app_records c on c.id=p.customer_id
      where p.id=p_actor and p.active and p.role='customer' and c.id=requested_member and c.kind='customer' and c.status='active'
        and lower(c.data->>'email')=lower(p_contact->>'email') for share of p;
    if contact.id is null then raise exception 'STALE: Use the email on your linked member account.'; end if;
  elsif requested_member is not null then
    select c.* into contact from public.app_records c join public.app_records pass on pass.customer_id=c.id
      where p_row->>'kind'='enrollment' and pass.id=(p_row->'data'->>'pass')::uuid and pass.kind='pass'
        and pass.status='active' and c.id=requested_member and c.kind='customer' and c.status='active'
        and lower(c.data->>'email')=lower(p_contact->>'email');
    if contact.id is null then raise exception 'CREDIT: Select an active pass for this customer.'; end if;
  else
    insert into public.app_records(kind,title,status,location_id,data)
      values ('customer',p_contact->>'name','active',site,
        (p_contact-'name') || jsonb_build_object('location',site)) returning * into contact;
  end if;
  p_row := p_row || jsonb_build_object('customer_id',contact.id,
    'data',coalesce(p_row->'data','{}') || jsonb_build_object('customer',contact.id)
      || case when p_row->>'kind'='enrollment' then jsonb_build_object('member_association_verified',p_actor is not null)
        else '{}'::jsonb end);
  saved:=public.app_save_record(p_actor,p_row,p_resources,p_quantity,p_credit,jsonb_build_object('origin','public'));
  insert into public.app_portal_links(token_hash,record_id,expires_at) values (p_token_hash,saved.id,p_token_expires);
  insert into public.app_intake(id,bucket,record_id) values (p_key,p_bucket,saved.id);
  return saved;
end;
$$;
revoke all on function public.app_create_intake(uuid,text,jsonb,jsonb,uuid[],integer,uuid,text,timestamptz,uuid) from public,anon,authenticated;
grant execute on function public.app_create_intake(uuid,text,jsonb,jsonb,uuid[],integer,uuid,text,timestamptz,uuid) to service_role;
