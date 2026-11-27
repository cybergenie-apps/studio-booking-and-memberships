create function public.app_create_session_series(p_actor uuid, p_source uuid, p_version integer, p_copies jsonb)
returns jsonb language plpgsql set search_path = public, pg_catalog as $$
declare
  actor public.app_profiles;
  source public.app_records;
  entry jsonb;
  draft jsonb;
  item_date text;
  result jsonb := '[]'::jsonb;
  message text;
begin
  select * into actor from public.app_profiles where id = p_actor and active;
  select * into source from public.app_records where id = p_source and kind = 'session' for update;
  if actor.id is null or actor.role not in ('owner', 'manager', 'staff') or source.id is null
    or (actor.role = 'staff' and actor.location_id is not null and actor.location_id is distinct from source.location_id)
    or source.status <> 'open' or source.starts_at <= now() then
    raise exception 'SCHEDULE: Use an open session with an upcoming start time.';
  end if;
  if source.version <> p_version then
    raise exception 'STALE: This session changed. Reopen it before creating copies.';
  end if;
  if jsonb_array_length(p_copies) not between 1 and 12 then
    raise exception 'SCHEDULE: Choose one to twelve weekly copies.';
  end if;

  for entry in select value from jsonb_array_elements(p_copies) loop
    item_date := entry->>'day';
    draft := entry->'row';
    if entry ? 'issue' then
      result := result || jsonb_build_object('day',item_date,'state','unavailable','detail',entry->>'issue');
      continue;
    end if;
    if (draft->>'kind') is distinct from 'session' or (draft->>'status') is distinct from 'open'
      or (draft->>'location_id')::uuid is distinct from source.location_id then
      raise exception 'SCHEDULE: The copy must use the original session’s location.';
    end if;
    if exists (select 1 from public.app_records where id = (draft->>'id')::uuid) then
      result := result || jsonb_build_object('day',item_date,'state','already_scheduled');
      continue;
    end if;

    begin
      perform public.app_save_record(p_actor,draft,
        array(select value::uuid from jsonb_array_elements_text(entry->'resources')),
        p_event => jsonb_build_object('origin','weekly_series','source_id',p_source));
      result := result || jsonb_build_object('day',item_date,'state','created');
    exception when raise_exception then
      get stacked diagnostics message = message_text;
      if message !~ '^(CAPACITY|SCHEDULE):' then raise; end if;
      result := result || jsonb_build_object('day',item_date,'state','conflict',
        'detail',regexp_replace(message,'^[A-Z_]+: *',''));
    end;
  end loop;
  return result;
end
$$;
revoke all on function public.app_create_session_series(uuid, uuid, integer, jsonb) from public, anon, authenticated;
grant execute on function public.app_create_session_series(uuid, uuid, integer, jsonb) to service_role;
