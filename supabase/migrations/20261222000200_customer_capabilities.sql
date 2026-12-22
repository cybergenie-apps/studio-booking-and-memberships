-- Existing grants predate subject binding. Preserve records and require fresh
-- links for outstanding customer communications after the upgrade.
update public.app_messages set status='suppressed',leased_at=null,last_error='Customer link needs reissuing.'
where status in ('queued','retry','sending') and (studio_portal_token is not null or body like '%/portal/%');
delete from public.app_portal_links;

alter table public.app_portal_links
  add column subject_customer_id uuid references public.app_records(id) on delete cascade,
  add column contact_key text,
  add column record_kind text not null,
  add column purpose text not null default 'record' check(purpose in ('record','member','intake','notice'));
create index app_portal_links_subject on public.app_portal_links(subject_customer_id);
create index app_portal_links_record on public.app_portal_links(record_id);
alter table public.app_messages add column recipient_customer_id uuid,add column portal_token_hash text;
create index app_messages_customer_recipient on public.app_messages(recipient_customer_id);
update public.app_messages m set recipient_customer_id=r.customer_id
from public.app_records r where r.id=m.record_id and m.status in ('queued','retry','sending')
  and coalesce(m.dedup_key,'') not like 'alert:%';

create function public.app_contact_link_key(p_data jsonb)
returns text language sql immutable set search_path=public,pg_catalog as $$
  select case when p_data is null then null else encode(sha256(convert_to(
    jsonb_build_array(lower(btrim(coalesce(p_data->>'email',''))),btrim(coalesce(p_data->>'phone','')))::text,'UTF8')),'hex') end
$$;
revoke all on function public.app_contact_link_key(jsonb) from public,anon,authenticated;
grant execute on function public.app_contact_link_key(jsonb) to service_role;

create function public.app_bind_portal_link()
returns trigger language plpgsql set search_path=public,pg_catalog as $$
begin
  select r.customer_id,r.kind into new.subject_customer_id,new.record_kind
    from public.app_records r where r.id=new.record_id for share;
  select public.app_contact_link_key(data) into new.contact_key from public.app_records
    where id=new.subject_customer_id for share;
  return new;
end;
$$;
revoke all on function public.app_bind_portal_link() from public,anon,authenticated;
grant execute on function public.app_bind_portal_link() to service_role;
create trigger app_portal_link_subject before insert on public.app_portal_links
for each row execute function public.app_bind_portal_link();

create function public.app_issue_portal_link(p_record uuid,p_version integer,p_token_hash text,
  p_expires timestamptz,p_purpose text)
returns void language plpgsql set search_path=public,pg_catalog as $$
begin
  perform id from public.app_records where id=p_record and version=p_version for share;
  if not found then raise exception 'STALE: Refresh this item before sharing it.'; end if;
  if p_purpose='member' and p_expires>now()+interval '21 minutes' then
    raise exception 'STALE: Request a fresh member link.';
  end if;
  insert into public.app_portal_links(record_id,token_hash,expires_at,purpose)
    values(p_record,p_token_hash,p_expires,p_purpose);
end;
$$;
revoke all on function public.app_issue_portal_link(uuid,integer,text,timestamptz,text) from public,anon,authenticated;
grant execute on function public.app_issue_portal_link(uuid,integer,text,timestamptz,text) to service_role;

create function public.app_portal_record(p_token_hash text)
returns public.app_records language sql stable set search_path=public,pg_catalog as $$
  select r from public.app_portal_links l join public.app_records r on r.id=l.record_id
    left join public.app_records c on c.id=r.customer_id
  where l.token_hash=p_token_hash and l.expires_at>now() and l.record_kind=r.kind
    and l.subject_customer_id is not distinct from r.customer_id
    and l.contact_key is not distinct from public.app_contact_link_key(c.data)
$$;
revoke all on function public.app_portal_record(text) from public,anon,authenticated;
grant execute on function public.app_portal_record(text) to service_role;

-- Recheck the bearer grant under the same locks as the authorized mutation.
create function public.app_lock_portal_record(p_token_hash text,p_record uuid)
returns public.app_records language plpgsql set search_path=public,pg_catalog as $$
declare
  item public.app_records;
  session_id uuid;
  current_contact_key text;
begin
  select parent_id into session_id from public.app_records where id=p_record and kind='enrollment';
  perform id from public.app_records where id=session_id and kind='session' for update;
  select * into item from public.app_records where id=p_record for update;
  if item.id is null or (item.kind='enrollment' and item.parent_id is distinct from session_id) then
    raise exception 'STALE: This request link is no longer available.';
  end if;
  select public.app_contact_link_key(data) into current_contact_key from public.app_records where id=item.customer_id for share;
  perform l.token_hash from public.app_portal_links l where l.token_hash=p_token_hash and l.record_id=item.id
    and l.expires_at>clock_timestamp() and l.record_kind=item.kind
    and l.subject_customer_id is not distinct from item.customer_id and l.contact_key is not distinct from current_contact_key for share;
  if not found then raise exception 'STALE: This request link is no longer available.'; end if;
  return item;
end;
$$;
revoke all on function public.app_lock_portal_record(text,uuid) from public,anon,authenticated;
grant execute on function public.app_lock_portal_record(text,uuid) to service_role;

create function public.app_save_portal_record(p_token_hash text,p_record uuid,p_row jsonb,
  p_resources uuid[],p_quantity integer,p_credit uuid,p_event jsonb)
returns public.app_records language plpgsql set search_path=public,pg_catalog as $$
begin
  perform public.app_lock_portal_record(p_token_hash,p_record);
  return public.app_save_record(null,p_row,p_resources,p_quantity,p_credit,p_event);
end;
$$;
revoke all on function public.app_save_portal_record(text,uuid,jsonb,uuid[],integer,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.app_save_portal_record(text,uuid,jsonb,uuid[],integer,uuid,jsonb) to service_role;

create function public.app_bind_class_notice()
returns trigger language plpgsql set search_path=public,pg_catalog as $$
begin
  select customer_id into new.recipient_customer_id from public.app_records where id=new.record_id;
  new.portal_token_hash:=encode(sha256(convert_to(new.studio_portal_token,'UTF8')),'hex');
  return new;
end;
$$;
revoke all on function public.app_bind_class_notice() from public,anon,authenticated;
grant execute on function public.app_bind_class_notice() to service_role;
create trigger app_class_notice_subject before insert on public.app_messages
for each row when (new.studio_portal_token is not null) execute function public.app_bind_class_notice();

create function public.app_revoke_customer_access()
returns trigger language plpgsql set search_path=public,pg_catalog as $$
begin
  if old.customer_id is distinct from new.customer_id then
    if exists(select 1 from public.app_payments where record_id=new.id and tender='stripe' and
      (status='open' or (old.kind='pass' and old.status not in ('ended','cancelled','archived') and provider_subscription is not null))) then
      raise exception 'PAYMENT: Resolve existing online checkout or subscription billing before changing the customer.';
    end if;
    delete from public.app_portal_links where record_id=new.id;
    update public.app_messages set status='suppressed',leased_at=null,last_error='Customer changed.'
      where record_id=new.id and recipient_customer_id is not null and status in ('queued','retry','sending');
  end if;
  if new.kind='customer' and public.app_contact_link_key(old.data) is distinct from public.app_contact_link_key(new.data) then
    delete from public.app_portal_links where subject_customer_id=new.id;
    update public.app_messages set status='suppressed',leased_at=null,last_error='Customer contact details changed.'
      where recipient_customer_id=new.id and status in ('queued','retry','sending');
  end if;
  return new;
end;
$$;
revoke all on function public.app_revoke_customer_access() from public,anon,authenticated;
grant execute on function public.app_revoke_customer_access() to service_role;
create trigger app_customer_access_changed after update on public.app_records
for each row execute function public.app_revoke_customer_access();

-- Bind new member-initiated recurring checkouts to the verified application
-- account. Existing and ordinary guest checkouts remain operator-assisted.
alter table public.app_payments add column payer_profile_id uuid references public.app_profiles(id) on delete set null,
  add column payer_customer_id uuid,add column provider_customer text,
  add column checkout_subject_id uuid,add column checkout_contact_key text;
drop function public.app_begin_payment(uuid,integer,text,integer,text,text);
create function public.app_begin_payment(p_record uuid,p_version integer,p_purpose text,p_amount integer,
  p_period text,p_target text,p_payer uuid default null,p_portal_token_hash text default null)
returns public.app_payments language plpgsql set search_path=public,pg_catalog as $$
declare
  row_data public.app_records;
  result public.app_payments;
  contact_key text;
begin
  if p_portal_token_hash is not null then perform public.app_lock_portal_record(p_portal_token_hash,p_record); end if;
  select * into row_data from public.app_records where id=p_record for update;
  if row_data.id is null or row_data.version<>p_version or row_data.status in ('cancelled','archived','refunded','void','declined','ended')
    or row_data.hold_until<=now() then
    raise exception 'PAYMENT: The record changed or its hold expired. Refresh it before collecting payment.';
  end if;
  if row_data.kind='enrollment' and (nullif(row_data.data->>'pass','') is not null or
    exists(select 1 from public.app_credit_uses where enrollment_id=row_data.id)) then
    raise exception 'PAYMENT: Review the selected member pass before collecting payment.';
  end if;
  select public.app_contact_link_key(data) into contact_key from public.app_records where id=row_data.customer_id for share;
  if p_payer is not null then
    perform id from public.app_profiles where id=p_payer and role='customer' and active
      and customer_id=row_data.customer_id and row_data.kind='pass' and p_period in ('month','year') for share;
    if not found then raise exception 'PAYMENT: Use the linked member account to start this checkout.'; end if;
  end if;
  select * into result from public.app_payments
    where record_id=p_record and purpose=p_purpose and status='open' for update;
  if result.id is not null then
    if result.checkout_contact_key is distinct from coalesce(contact_key,'') or result.checkout_subject_id is distinct from row_data.customer_id then
      raise exception 'PAYMENT: Resolve the earlier checkout before collecting payment.';
    end if;
    if result.payer_customer_id is not null and
      (p_payer is null or result.payer_profile_id is distinct from p_payer or result.payer_customer_id is distinct from row_data.customer_id) then
      raise exception 'PAYMENT: The current checkout belongs to the account that started it.';
    end if;
    if result.amount<>p_amount then
      raise exception 'PAYMENT: A checkout for an earlier amount is still open. Resolve it before charging again.';
    end if;
    return result;
  end if;
  if exists (select 1 from public.app_payments where record_id=p_record and purpose=p_purpose and status='issue') then
    raise exception 'PAYMENT: This charge has already been collected or needs reconciliation.';
  end if;
  insert into public.app_payments(record_id,purpose,amount,currency,period,target_status,payer_profile_id,payer_customer_id,
    checkout_subject_id,checkout_contact_key)
    values(p_record,p_purpose,p_amount,'usd',p_period,p_target,p_payer,
      case when p_payer is not null then row_data.customer_id end,row_data.customer_id,coalesce(contact_key,'')) returning * into result;
  return result;
end;
$$;
revoke all on function public.app_begin_payment(uuid,integer,text,integer,text,text,uuid,text) from public,anon,authenticated;
grant execute on function public.app_begin_payment(uuid,integer,text,integer,text,text,uuid,text) to service_role;
