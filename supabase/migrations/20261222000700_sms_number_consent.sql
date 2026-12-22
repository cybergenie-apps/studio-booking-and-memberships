-- Older opt-in flags cannot establish which number was confirmed.
update public.app_records set data=data||'{"sms_consent":false,"sms_consent_review_required":true}',
  version=version+1,updated_at=now()
  where kind='customer' and data->>'sms_consent'='true';
alter table public.app_messages add column sms_consent_at timestamptz;
update public.app_messages set status='suppressed',leased_at=null,last_error='Text permission needs confirmation.'
  where channel='sms' and status in ('queued','retry','sending');

create function public.app_normalized_sms_phone(p_phone text)
returns text language sql immutable set search_path=pg_catalog as $$
  select case
    when length(digits)=10 and left(trimmed,1)<>'+' then '+1'||digits
    when (length(digits)=11 and left(digits,1)='1') or
      (left(trimmed,1)='+' and length(digits) between 8 and 15) then '+'||digits
  end from (select regexp_replace(coalesce(p_phone,''),'[^0-9]','','g') digits,
    btrim(coalesce(p_phone,'')) trimmed) parts;
$$;
revoke all on function public.app_normalized_sms_phone(text) from public,anon,authenticated;
grant execute on function public.app_normalized_sms_phone(text) to service_role;

create function public.app_check_sms_number_consent()
returns trigger language plpgsql set search_path=public,pg_catalog as $$
declare
  phone text:=public.app_normalized_sms_phone(new.data->>'phone');
  evidence_changed boolean:=true;
begin
  if tg_op='UPDATE' then
    evidence_changed:=old.data->'sms_consent' is distinct from new.data->'sms_consent' or
      old.data->>'sms_consent_phone' is distinct from new.data->>'sms_consent_phone' or
      old.data->>'sms_consent_at' is distinct from new.data->>'sms_consent_at' or
      old.data->>'sms_consent_source' is distinct from new.data->>'sms_consent_source' or
      old.data->>'sms_consent_recorded_by' is distinct from new.data->>'sms_consent_recorded_by';
    if new.data->'sms_consent'='true'::jsonb and public.app_normalized_sms_phone(old.data->>'phone') is distinct from phone then
      raise exception 'CONSENT: Save the new number before confirming text permission.';
    end if;
    if evidence_changed and old.data->'sms_consent'='true'::jsonb then
      update public.app_messages set status='suppressed',leased_at=null,last_error='Text permission changed.'
        where recipient_customer_id=new.id and channel='sms' and status in ('queued','retry','sending');
    end if;
  end if;
  if new.data->'sms_consent'='true'::jsonb then
    if phone is null or new.data->>'sms_consent_phone' is distinct from phone or
      new.data->>'sms_consent_source' is distinct from 'staff' or new.data->>'sms_consent_at' is null or
      not isfinite((new.data->>'sms_consent_at')::timestamptz) or new.data->>'sms_consent_recorded_by' is null then
      raise exception 'CONSENT: Record permission for this mobile number.';
    end if;
    if evidence_changed and not exists(select 1 from public.app_profiles
      where id::text=new.data->>'sms_consent_recorded_by' and active and role in ('owner','manager','staff')) then
      raise exception 'CONSENT: An active operator must confirm text permission.';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.app_check_sms_number_consent() from public,anon,authenticated;
grant execute on function public.app_check_sms_number_consent() to service_role;
create trigger app_sms_number_consent after insert or update on public.app_records
for each row when (new.kind='customer') execute function public.app_check_sms_number_consent();
