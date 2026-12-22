-- The reservation and its credit use must agree at transaction commit.
-- This check is deferred because app_save_record writes the seat first.
create function public.app_verify_enrollment_credit(p_enrollment uuid)
returns void language plpgsql set search_path=public,pg_catalog as $$
declare
  item public.app_records;
  selected_pass uuid;
  used_pass uuid;
  pass public.app_records;
begin
  select * into item from public.app_records where id=p_enrollment and kind='enrollment';
  if item.id is null or item.status not in ('payment_due','reserved','waitlisted','checked_in','completed') then return; end if;
  selected_pass:=nullif(item.data->>'pass','')::uuid;
  select pass_id into used_pass from public.app_credit_uses where enrollment_id=item.id;
  if selected_pass is null then
    if used_pass is not null then raise exception 'CREDIT: Match the credit use to the enrollment pass.'; end if;
    return;
  end if;
  select * into pass from public.app_records where id=selected_pass and kind='pass' for share;
  if item.customer_id is null or pass.id is null or pass.customer_id is distinct from item.customer_id then
    raise exception 'CREDIT: Select the member who owns this pass.';
  end if;
  if item.status='waitlisted' then
    if used_pass is not null then raise exception 'CREDIT: Waitlisted visits do not reserve a credit.'; end if;
    if pass.status<>'active' or (pass.data->>'expires_on')::date<current_date or (pass.data->>'valid_from')::date>current_date then
      raise exception 'CREDIT: Select an active pass for this customer.';
    end if;
    if not coalesce((pass.data->>'unlimited')::boolean,false) and
      (select count(*) from public.app_credit_uses where pass_id=pass.id and cycle=coalesce((pass.data->>'credit_cycle')::integer,0))
      >=coalesce((pass.data->>'credits')::integer,0) then raise exception 'CREDIT: This pass has no credits left.'; end if;
  elsif item.status='payment_due' or item.amount_cents<>0 or used_pass is distinct from selected_pass then
    raise exception 'CREDIT: Reserve this visit with its member pass and credit.';
  end if;
end;
$$;
revoke all on function public.app_verify_enrollment_credit(uuid) from public,anon,authenticated;
grant execute on function public.app_verify_enrollment_credit(uuid) to service_role;

create function public.app_check_enrollment_credit()
returns trigger language plpgsql set search_path=public,pg_catalog as $$
begin
  if tg_table_name='app_records' then
    perform public.app_verify_enrollment_credit(new.id);
  else
    if tg_op<>'INSERT' then perform public.app_verify_enrollment_credit(old.enrollment_id); end if;
    if tg_op<>'DELETE' and (tg_op='INSERT' or new.enrollment_id is distinct from old.enrollment_id) then
      perform public.app_verify_enrollment_credit(new.enrollment_id);
    end if;
  end if;
  return null;
end;
$$;
revoke all on function public.app_check_enrollment_credit() from public,anon,authenticated;
grant execute on function public.app_check_enrollment_credit() to service_role;
create constraint trigger app_enrollment_credit_insert after insert on public.app_records
deferrable initially deferred for each row when (new.kind='enrollment')
execute function public.app_check_enrollment_credit();
create constraint trigger app_enrollment_credit_change after update on public.app_records
deferrable initially deferred for each row when (new.kind='enrollment' and (old.status<>new.status
  or old.customer_id is distinct from new.customer_id or old.data->>'pass' is distinct from new.data->>'pass'
  or old.amount_cents<>new.amount_cents))
execute function public.app_check_enrollment_credit();
create constraint trigger app_credit_enrollment_consistency after insert or update or delete on public.app_credit_uses
deferrable initially deferred for each row execute function public.app_check_enrollment_credit();

-- A member correction on an unused pass is allowed. Existing visits and
-- credit history must retain their matching owner.
create function public.app_preserve_pass_owner()
returns trigger language plpgsql set search_path=public,pg_catalog as $$
begin
  if exists(select 1 from public.app_records e where e.kind='enrollment' and (new.customer_id is null or e.customer_id is distinct from new.customer_id)
    and ((e.data->>'pass'=new.id::text and e.status in ('payment_due','reserved','waitlisted','checked_in','completed'))
      or exists(select 1 from public.app_credit_uses u where u.enrollment_id=e.id and u.pass_id=new.id))) then
    raise exception 'CREDIT: Resolve existing visits before changing this pass member.';
  end if;
  return new;
end;
$$;
revoke all on function public.app_preserve_pass_owner() from public,anon,authenticated;
grant execute on function public.app_preserve_pass_owner() to service_role;
create trigger app_pass_owner_consistency after update of customer_id on public.app_records
for each row when (new.kind='pass' and old.customer_id is distinct from new.customer_id) execute function public.app_preserve_pass_owner();
