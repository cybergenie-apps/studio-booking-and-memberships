create function public.app_require_studio_checkin_waiver()
returns trigger language plpgsql set search_path=public,pg_catalog as $$
begin
  if new.kind='enrollment' and new.status='checked_in' and new.data->>'waiver_revision' is not null
    and (tg_op='INSERT' or old.status is distinct from new.status
      or old.customer_id is distinct from new.customer_id
      or old.parent_id is distinct from new.parent_id
      or old.data->>'waiver_revision' is distinct from new.data->>'waiver_revision')
    and not exists (
      select 1 from public.app_studio_waiver_for_visit(new.customer_id,new.data->>'waiver_revision',new.id,
        new.parent_id,new.data->'waiver_member'=jsonb_build_array(new.customer_id,new.parent_id,new.data->>'waiver_revision'))
    ) then
    raise exception 'WAIVER: A signed waiver is required before check-in.';
  end if;
  return new;
end;
$$;
revoke all on function public.app_require_studio_checkin_waiver() from public,anon,authenticated;
create trigger app_check_studio_waiver
after insert or update of status,customer_id,parent_id,data on public.app_records
for each row execute function public.app_require_studio_checkin_waiver();
