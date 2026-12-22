-- Replace the existing transaction as a forward migration. Resource locks,
-- allocation/credit updates and class notices retain their existing contract.
create or replace function public.app_save_record(p_actor uuid, p_row jsonb, p_resources uuid[] default '{}',
  p_quantity integer default 1, p_credit uuid default null, p_event jsonb default '{}')
returns public.app_records language plpgsql set search_path = public, pg_catalog as $$
declare
  saved public.app_records;
  previous public.app_records;
  rid uuid := (p_row->>'id')::uuid;
  res public.app_records;
  pass public.app_records;
  scheduled public.app_records;
  old_session uuid;
  new_session uuid := (p_row->>'parent_id')::uuid;
  begin_at timestamptz := (p_row->>'starts_at')::timestamptz;
  finish_at timestamptz := (p_row->>'ends_at')::timestamptz;
  hold timestamptz := (p_row->>'hold_until')::timestamptz;
  cap integer;
  pass_cycle integer;
begin
  -- An enrollment and a class change take the class lock before the
  -- enrollment lock. The prepared dates must still match the locked class.
  if p_row->>'kind'='enrollment' then
    select parent_id into old_session from public.app_records where id=rid;
    perform id from public.app_records where kind='session' and id in (old_session,new_session)
      order by id for update;
    if new_session is not null then
      select * into scheduled from public.app_records where id=new_session and kind='session';
    end if;
  end if;
  select * into previous from public.app_records where id = rid for update;
  if previous.id is not null then
    if previous.kind <> p_row->>'kind' or previous.version <> coalesce((p_row->>'version')::integer,0) then
      raise exception 'STALE: This record changed. Refresh it before saving.';
    end if;
    if previous.amount_cents<>coalesce((p_row->>'amount_cents')::integer,0) and exists (
      select 1 from public.app_payments where record_id=rid and status in ('open','paid','issue')
    ) then raise exception 'PAYMENT: Resolve the existing payment before changing this total.'; end if;
    if previous.hold_until is not null and previous.hold_until <= now()
      and cardinality(p_resources) > 0 and p_row->>'status' in ('confirmed','reserved','checked_in') then
      raise exception 'HOLD_EXPIRED: The hold expired. Create a new hold before confirming.';
    end if;
  elsif coalesce((p_row->>'version')::integer,0) <> 0 then
    raise exception 'STALE: This record is no longer available.';
  end if;

  if p_row->>'kind'='enrollment' and new_session is not null then
    if scheduled.id is null or scheduled.starts_at is distinct from begin_at or scheduled.ends_at is distinct from finish_at
      or scheduled.location_id is distinct from (p_row->>'location_id')::uuid
      or scheduled.assignee_id is distinct from (p_row->>'assignee_id')::uuid then
      raise exception 'STALE: The class changed. Refresh it before saving this registration.';
    end if;
    if (previous.id is null or previous.parent_id is distinct from new_session
        or previous.status='waitlisted' and p_row->>'status'<>'waitlisted')
      and p_row->>'status' in ('reserved','payment_due','waitlisted','checked_in','completed')
      and (scheduled.status<>'open' or scheduled.starts_at<=clock_timestamp()) then
      raise exception 'SCHEDULE: Choose an open future class.';
    end if;
    if p_row->>'status' in ('payment_due','reserved','checked_in','completed') and not new_session=any(p_resources) then
      raise exception 'SCHEDULE: Reserve the selected class.';
    end if;
  end if;

  -- Lock the old and new resources in consistent order. Include released resources so a
  -- concurrent booking observes the end of a cancellation after acquiring the lock.
  perform id from public.app_records
    where id = any(p_resources) or id in (select resource_id from public.app_allocations where record_id = rid)
    order by id for update;
  if cardinality(p_resources) > 0 and
     (p_quantity < 1 or begin_at is null or finish_at is null or finish_at <= begin_at) then
    raise exception 'SCHEDULE: Enter a valid time range and quantity.';
  end if;
  for res in select * from public.app_records where id = any(p_resources) loop
    cap := coalesce((res.data->>'capacity')::integer,1);
    if res.id = rid or res.status in ('archived','cancelled','inactive') or
      (res.status = 'closed' and not exists (
        select 1 from public.app_allocations where record_id = rid and resource_id = res.id
          and starts_at = begin_at and ends_at = finish_at and quantity >= p_quantity
      )) then
      raise exception 'SCHEDULE: % is unavailable.', res.title;
    end if;
    if p_quantity > cap or exists (
      with occupied as (
        select greatest(a.starts_at,begin_at) as point, a.ends_at, a.quantity
        from public.app_allocations a
        where a.resource_id = res.id and a.record_id <> rid
          and a.starts_at < finish_at and a.ends_at > begin_at
          and (a.expires_at is null or a.expires_at > now())
      ), points as (
        select begin_at as point union select occupied.point from occupied
      )
      select 1 from points
      where p_quantity + (select coalesce(sum(quantity),0) from occupied
        where occupied.point <= points.point and occupied.ends_at > points.point) > cap
    ) then
      raise exception 'CAPACITY: % has no room for this time and quantity.', res.title;
    end if;
  end loop;
  if (select count(*) from public.app_records where id = any(p_resources)) <> cardinality(p_resources) then
    raise exception 'SCHEDULE: A selected resource could not be found.';
  end if;

  perform id from public.app_records where id = p_credit or id in (
    select pass_id from public.app_credit_uses where enrollment_id = rid
  ) order by id for update;
  if p_credit is not null then
    select * into pass from public.app_records where id = p_credit;
    if pass.kind is distinct from 'pass' or pass.status <> 'active'
      or pass.customer_id is distinct from (p_row->>'customer_id')::uuid or pass.customer_id is null
      or (pass.data->>'expires_on')::date < current_date or (pass.data->>'valid_from')::date>current_date then
      raise exception 'CREDIT: Select an active pass for this customer.';
    end if;
    select cycle into pass_cycle from public.app_credit_uses where enrollment_id = rid and pass_id = p_credit;
    pass_cycle := coalesce(pass_cycle,(pass.data->>'credit_cycle')::integer,0);
    if not coalesce((pass.data->>'unlimited')::boolean,false) and
      (select count(*) from public.app_credit_uses where pass_id = p_credit and cycle = pass_cycle and enrollment_id <> rid)
        >= coalesce((pass.data->>'credits')::integer,0) then
      raise exception 'CREDIT: This pass has no credits left.';
    end if;
  end if;
  if previous.kind = 'pass' and not coalesce((p_row->'data'->>'unlimited')::boolean,false)
    and (select count(*) from public.app_credit_uses where pass_id = rid and cycle = coalesce((previous.data->>'credit_cycle')::integer,0)) >
      coalesce((p_row->'data'->>'credits')::integer,0) then
    raise exception 'CREDIT: The pass has already used more credits than this new balance allows.';
  end if;
  if previous.id is not null and p_row->'data' ? 'capacity' and exists (
    with active as (
      select a.starts_at, a.ends_at, a.quantity from public.app_allocations a
      where a.resource_id = rid and a.ends_at > now() and (a.expires_at is null or a.expires_at > now())
    )
    select 1 from active origin where (select coalesce(sum(quantity),0) from active
      where starts_at <= greatest(origin.starts_at,now()) and ends_at > greatest(origin.starts_at,now())) >
      (p_row->'data'->>'capacity')::integer
  ) then
    raise exception 'CAPACITY: The new capacity is below existing reservations.';
  end if;
  if previous.kind='session' and (previous.starts_at is distinct from begin_at or previous.ends_at is distinct from finish_at
    or previous.location_id is distinct from (p_row->>'location_id')::uuid) then
    if previous.status in ('completed','cancelled','archived') or exists (
      select 1 from public.app_records where kind='enrollment' and parent_id=rid and status in ('checked_in','completed')
    ) then raise exception 'SCHEDULE: Keep the original time and location for recorded attendance.'; end if;
    if previous.location_id is distinct from (p_row->>'location_id')::uuid and (
      exists (select 1 from public.app_records where kind='enrollment' and parent_id=rid and status in ('reserved','payment_due','waitlisted'))
      or exists (select 1 from public.app_allocations where resource_id=rid and (expires_at is null or expires_at>now()))
    ) then raise exception 'SCHEDULE: Resolve the active roster before changing its studio.'; end if;
    if (previous.starts_at is distinct from begin_at or previous.ends_at is distinct from finish_at) and exists (
      select 1 from public.app_records where kind='enrollment' and parent_id=rid and status in ('reserved','payment_due','waitlisted')
    ) then
      if previous.starts_at<=clock_timestamp() or begin_at<=clock_timestamp() or finish_at is null
        or p_row->>'status' not in ('open','closed') then
        raise exception 'SCHEDULE: Only a future open or closed class can move with a roster.';
      end if;
      if exists (select 1 from public.app_allocations a left join public.app_records child on child.id=a.record_id
        where a.resource_id=rid and (a.expires_at is null or a.expires_at>now())
          and (child.kind is distinct from 'enrollment' or child.parent_id is distinct from rid
            or child.status not in ('reserved','payment_due'))) then
        raise exception 'SCHEDULE: Resolve inconsistent class allocations before rescheduling.';
      end if;
      if (select coalesce(sum(quantity),0) from public.app_allocations
        where resource_id=rid and (expires_at is null or expires_at>now()))>coalesce((p_row->'data'->>'capacity')::integer,1) then
        raise exception 'CAPACITY: The new capacity is below existing reservations.';
      end if;
    elsif (previous.starts_at is distinct from begin_at or previous.ends_at is distinct from finish_at) and exists (
      select 1 from public.app_allocations where resource_id=rid and (expires_at is null or expires_at>now())
    ) then raise exception 'SCHEDULE: Resolve inconsistent class allocations before rescheduling.'; end if;
  end if;
  if previous.id is not null and previous.kind = 'departure'
    and (previous.starts_at is distinct from begin_at or previous.ends_at is distinct from finish_at)
    and exists (select 1 from public.app_allocations where resource_id = rid and (expires_at is null or expires_at > now())) then
    raise exception 'SCHEDULE: Resolve the current bookings before changing departure times.';
  end if;

  insert into public.app_records (id,kind,title,status,data,customer_id,location_id,parent_id,assignee_id,
    starts_at,ends_at,hold_until,amount_cents)
  values (rid,p_row->>'kind',p_row->>'title',p_row->>'status',coalesce(p_row->'data','{}'),
    (p_row->>'customer_id')::uuid,(p_row->>'location_id')::uuid,(p_row->>'parent_id')::uuid,
    (p_row->>'assignee_id')::uuid,begin_at,finish_at,hold,coalesce((p_row->>'amount_cents')::integer,0))
  on conflict (id) do update set title = excluded.title, status = excluded.status, data = excluded.data,
    customer_id = excluded.customer_id, location_id = excluded.location_id, parent_id = excluded.parent_id,
    assignee_id = excluded.assignee_id, starts_at = excluded.starts_at, ends_at = excluded.ends_at,
    hold_until = excluded.hold_until, amount_cents = excluded.amount_cents,
    version = app_records.version + 1, updated_at = now()
  returning * into saved;

  if saved.kind='session' and previous.id is not null and
    (saved.starts_at is distinct from previous.starts_at or saved.ends_at is distinct from previous.ends_at or
      saved.assignee_id is distinct from previous.assignee_id or saved.data->>'instructor' is distinct from previous.data->>'instructor' or
      saved.data->>'room' is distinct from previous.data->>'room' or saved.status='cancelled' and previous.status<>'cancelled') then
    if saved.status='cancelled' then
      update public.app_records set status='cancelled',hold_until=null,version=version+1,updated_at=now(),
        data=data || jsonb_build_object('cancelled_by_studio',saved.version)
        where kind='enrollment' and parent_id=rid and status in ('reserved','waitlisted','payment_due');
      delete from public.app_credit_uses where enrollment_id in (
        select id from public.app_records where parent_id=rid and status='cancelled' and data->>'cancelled_by_studio'=saved.version::text);
      delete from public.app_allocations where resource_id=rid and record_id in (
        select id from public.app_records where parent_id=rid and status='cancelled');
    else
      update public.app_records set starts_at=saved.starts_at,ends_at=saved.ends_at,assignee_id=saved.assignee_id,
        version=version+1,updated_at=now() where kind='enrollment' and parent_id=rid and status in ('reserved','waitlisted','payment_due');
      update public.app_allocations set starts_at=saved.starts_at,ends_at=saved.ends_at where resource_id=rid
        and record_id in (select id from public.app_records where kind='enrollment' and parent_id=rid and status in ('reserved','payment_due'));
    end if;
    with recipients as materialized (
      select child.id as enrollment_id,contact.data->>'email' as email,
        replace(gen_random_uuid()::text||gen_random_uuid()::text,'-','') as token
      from public.app_records child
      join public.app_records contact on contact.id=child.customer_id and contact.kind='customer'
      where child.kind='enrollment' and child.parent_id=rid and nullif(contact.data->>'email','') is not null
        and ((saved.status='cancelled' and child.data->>'cancelled_by_studio'=saved.version::text)
          or (saved.status<>'cancelled' and child.status in ('reserved','payment_due','waitlisted')))
    ), links as (
      insert into public.app_portal_links(token_hash,record_id,expires_at,purpose)
      select encode(sha256(convert_to(token,'UTF8')),'hex'),enrollment_id,now()+interval '30 days','notice' from recipients
      returning record_id
    ), notices as (
      insert into public.app_messages(record_id,channel,recipient,subject,body,dedup_key,studio_portal_token)
      select recipient.enrollment_id,'email',recipient.email,
        saved.title||case when saved.status='cancelled' then ' was canceled' else ' was updated' end,
        case when saved.status='cancelled' then 'The studio canceled this class. Open your booking for details.'
          else concat_ws(' ','The studio updated this class.',
            case when saved.starts_at is distinct from previous.starts_at or saved.ends_at is distinct from previous.ends_at
              then 'The class time changed.' end,
            case when saved.data->>'instructor' is distinct from previous.data->>'instructor'
              then coalesce((select 'Your instructor is now '||teacher.title||'.' from public.app_records teacher
                  where teacher.id=(saved.data->>'instructor')::uuid),'The instructor assignment changed.') end,
            case when saved.data->>'room' is distinct from previous.data->>'room'
              then coalesce((select 'The class will meet in '||room.title||'.' from public.app_records room
                  where room.id=(saved.data->>'room')::uuid),'The room assignment changed.') end,
            'Open your booking for the latest details.') end,
        'studio-session:'||saved.id||':'||saved.version||':'||recipient.enrollment_id,recipient.token
      from recipients recipient join links on links.record_id=recipient.enrollment_id
      on conflict(dedup_key) do nothing
      returning id
    )
    insert into public.app_events(record_id,actor_id,type,detail)
      select saved.id,p_actor,'class_roster_updated',jsonb_build_object('message',
        count(*)||' registration notices queued. Check affected registrations to follow up with anyone without an email.')
      from notices;
  end if;
  delete from public.app_allocations where record_id = rid;
  insert into public.app_allocations(record_id,resource_id,starts_at,ends_at,quantity,expires_at)
    select rid, unnest(p_resources), begin_at, finish_at, p_quantity, hold;
  if previous.kind='enrollment' and saved.status='cancelled' and (
       previous.data->>'late_cancel_credit'='true' or
       (previous.status='reserved' and previous.data->>'keep_late_credit'='true' and previous.starts_at is not null
        and now() > previous.starts_at - make_interval(hours=>coalesce((previous.data->>'cancel_hours')::integer,0)))
     ) and exists (select 1 from public.app_credit_uses where enrollment_id=rid) then
    update public.app_records set data=data || '{"late_cancel_credit":true}'::jsonb where id=rid returning * into saved;
  else
    delete from public.app_credit_uses where enrollment_id = rid;
  end if;
  if p_credit is not null then
    insert into public.app_credit_uses(enrollment_id, pass_id, cycle) values (rid,p_credit,pass_cycle);
  end if;
  insert into public.app_events(record_id,actor_id,type,detail)
    values (rid,p_actor,case when previous.id is null then 'created'
      when previous.status <> saved.status then 'status_changed' else 'updated' end,
      jsonb_build_object('from',previous.status,'to',saved.status) || coalesce(p_event,'{}'));
  return saved;
end
$$;
