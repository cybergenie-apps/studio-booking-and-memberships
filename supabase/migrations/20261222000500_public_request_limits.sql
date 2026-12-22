alter table public.app_intake add column offer_id uuid,add column source_bucket text check(source_bucket is null or source_bucket ~ '^[0-9a-f]{64}$'),
  add column member_authenticated boolean not null default false;
create index app_intake_recent on public.app_intake(created_at);
create index app_intake_offer on public.app_intake(offer_id,created_at) where not member_authenticated;
create index app_intake_source on public.app_intake(source_bucket,created_at) where source_bucket is not null;

drop function public.app_create_intake(uuid,text,jsonb,jsonb,uuid[],integer,uuid,text,timestamptz,uuid);
create function public.app_create_intake(p_key uuid,p_bucket text,p_contact jsonb,p_row jsonb,
  p_resources uuid[],p_quantity integer,p_credit uuid,p_token_hash text,p_token_expires timestamptz,
  p_actor uuid default null,p_source_bucket text default null,p_pass_token_hash text default null)
returns public.app_records language plpgsql set search_path=public,pg_catalog as $$
declare
  found_record public.app_records;
  contact public.app_records;
  saved public.app_records;
  linked_pass public.app_records;
  requested_member uuid := (p_row->>'customer_id')::uuid;
  site uuid := (p_row->>'location_id')::uuid;
  offer uuid := case when p_row->>'kind'='enrollment' then (p_row->>'parent_id')::uuid
    when p_row->>'kind'='pass' then (p_row->'data'->>'plan')::uuid end;
  cutoff timestamptz := now()-interval '15 minutes';
  notice_token text;
begin
  -- One installation-wide lock makes the independent budgets and request
  -- deduplication atomic, including concurrent requests from different emails.
  perform pg_advisory_xact_lock(hashtextextended('studio:public-intake',42));
  select r.* into found_record from public.app_records r join public.app_intake i on r.id=i.record_id
    where i.id=p_key and i.bucket=p_bucket;
  if found_record.id is not null then
    if (public.app_portal_record(p_token_hash)).id is distinct from found_record.id then
      raise exception 'STALE: This request link is no longer available.';
    end if;
    return found_record;
  end if;
  if (select count(*) from public.app_intake where bucket=p_bucket and created_at>cutoff)>=12 then
    raise exception 'RATE_LIMIT: Too many recent requests. Please try again in a few minutes.';
  end if;
  if p_actor is null and (
    (select count(*) from public.app_intake where not member_authenticated and created_at>cutoff)>=300
    or (offer is not null and (select count(*) from public.app_intake where not member_authenticated and offer_id=offer and created_at>cutoff)>=150)
    or (p_source_bucket is not null and (select count(*) from public.app_intake
      where not member_authenticated and source_bucket=p_source_bucket and created_at>cutoff)>=12)
  ) then raise exception 'RATE_LIMIT: Too many recent requests. Please try again in a few minutes.'; end if;
  update public.app_intake set source_bucket=null where source_bucket is not null and created_at<=cutoff;
  if p_row->>'kind'='enrollment' and offer is not null then
    perform id from public.app_records where id=offer and kind='session' for update;
  end if;
  if p_row->>'kind'='enrollment' and nullif(p_row->'data'->>'pass','') is not null then
    if p_pass_token_hash is null then raise exception 'STALE: Request a fresh pass link.'; end if;
    linked_pass:=public.app_lock_portal_record(p_pass_token_hash,(p_row->'data'->>'pass')::uuid);
    if linked_pass.kind<>'pass' or linked_pass.customer_id is distinct from requested_member then
      raise exception 'CREDIT: Select an active pass for this customer.';
    end if;
  end if;
  if p_actor is not null then
    select c.* into contact from public.app_profiles p join public.app_records c on c.id=p.customer_id
      where p.id=p_actor and p.active and p.role='customer' and c.id=requested_member and c.kind='customer' and c.status='active'
        and lower(c.data->>'email')=lower(p_contact->>'email') for share of p,c;
    if contact.id is null then raise exception 'STALE: Use the email on your linked member account.'; end if;
  elsif requested_member is not null then
    select c.* into contact from public.app_records c join public.app_records pass on pass.customer_id=c.id
      where p_row->>'kind'='enrollment' and pass.id=(p_row->'data'->>'pass')::uuid and pass.kind='pass'
        and pass.status='active' and c.id=requested_member and c.kind='customer' and c.status='active'
        and lower(c.data->>'email')=lower(p_contact->>'email') for update of pass for share of c;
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
  insert into public.app_portal_links(token_hash,record_id,expires_at,purpose)
    values(p_token_hash,saved.id,p_token_expires,'intake');
  insert into public.app_intake(id,bucket,record_id,offer_id,source_bucket,member_authenticated)
    values(p_key,p_bucket,saved.id,offer,case when p_actor is null then p_source_bucket end,p_actor is not null);
  if saved.kind in ('enrollment','pass') and nullif(contact.data->>'email','') is not null then
    notice_token:=replace(gen_random_uuid()::text||gen_random_uuid()::text,'-','');
    insert into public.app_portal_links(token_hash,record_id,expires_at,purpose)
      values(encode(sha256(convert_to(notice_token,'UTF8')),'hex'),saved.id,p_token_expires,'notice');
    insert into public.app_messages(record_id,channel,recipient,subject,body,dedup_key,studio_portal_token)
      values(saved.id,'email',contact.data->>'email','Studio Booking update',
        saved.title||' is now '||replace(saved.status,'_',' ')||'.','intake:'||saved.id,notice_token);
  end if;
  return saved;
end;
$$;
revoke all on function public.app_create_intake(uuid,text,jsonb,jsonb,uuid[],integer,uuid,text,timestamptz,uuid,text,text) from public,anon,authenticated;
grant execute on function public.app_create_intake(uuid,text,jsonb,jsonb,uuid[],integer,uuid,text,timestamptz,uuid,text,text) to service_role;

create function public.app_add_guest_message(p_token_hash text,p_text text)
returns void language plpgsql set search_path=public,pg_catalog as $$
declare
  item public.app_records;
  cutoff timestamptz := now()-interval '15 minutes';
begin
  perform pg_advisory_xact_lock(hashtextextended('studio:guest-messages',42));
  item:=public.app_portal_record(p_token_hash);
  if item.id is null then raise exception 'STALE: This request link is no longer available.'; end if;
  item:=public.app_lock_portal_record(p_token_hash,item.id);
  if item.id is null or item.kind not in ('ticket','event','inquiry','request','enrollment')
    or item.status in ('cancelled','refunded','closed','completed','expired') or length(btrim(p_text)) not between 1 and 1500 then
    raise exception 'STALE: This request can no longer receive an update.';
  end if;
  if (select count(*) from public.app_events where record_id=item.id and type='guest_message' and created_at>cutoff)>=12
    or (select count(*) from public.app_events where type='guest_message' and created_at>cutoff)>=300 then
    raise exception 'RATE_LIMIT: Too many recent updates. Please try again in a few minutes.';
  end if;
  insert into public.app_events(record_id,type,detail) values(item.id,'guest_message',jsonb_build_object('message',p_text));
end;
$$;
revoke all on function public.app_add_guest_message(text,text) from public,anon,authenticated;
grant execute on function public.app_add_guest_message(text,text) to service_role;
create index app_events_guest_message_time on public.app_events(created_at) where type='guest_message';
