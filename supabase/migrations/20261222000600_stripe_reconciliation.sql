-- Pending events carry only the identifiers and amounts needed for matching.
-- The existing provider event ledger continues to record settled dispositions.
alter table public.app_provider_events add column disposition text;
create table public.app_stripe_pending_events (
  id text primary key,
  payment_id uuid,
  record_id uuid,
  category text not null check(category in ('paid','expired','refund','initial_invoice','renewal','renewal_failed','subscription_ended')),
  amount integer not null,
  currency text not null,
  checkout text,
  intent text,
  subscription text,
  provider_customer text,
  occurred_at bigint not null,
  cycle_at bigint,
  last_attempt_at timestamptz,
  last_error_code text,
  received_at timestamptz not null default now()
);
alter table public.app_stripe_pending_events enable row level security;
revoke all on public.app_stripe_pending_events from public,anon,authenticated;
grant all on public.app_stripe_pending_events to service_role;
create index app_stripe_pending_payment on public.app_stripe_pending_events(payment_id);
create index app_stripe_pending_intent on public.app_stripe_pending_events(intent);

create function public.app_process_stripe_event(p_id text)
returns text language plpgsql set search_path=public,pg_catalog as $$
declare
  incoming public.app_stripe_pending_events;
  pay public.app_payments;
  item public.app_records;
  locked_parent uuid;
  state text;
  paid_total integer;
  has_refund boolean;
  priority integer;
  update_state boolean;
  advance_cycle boolean;
  billing_cycle bigint;
  previous_credit_cycle bigint;
  legacy_billing_time bigint;
  legacy_zero_bound bigint;
  uncertain_legacy_cycle boolean:=false;
  contact_key text;
  wrong_owner boolean;
  stale_checkout boolean;
begin
  select * into incoming from public.app_stripe_pending_events where id=p_id for update;
  if incoming.id is null then return 'duplicate'; end if;
  if incoming.payment_id is not null then
    select * into pay from public.app_payments where id=incoming.payment_id;
  elsif incoming.category='refund' and incoming.intent is not null then
    if (select count(*) from public.app_payments where provider_intent=incoming.intent and tender='stripe')>1
      then return 'unmatched'; end if;
    select * into pay from public.app_payments where provider_intent=incoming.intent and tender='stripe';
  else return 'unmatched'; end if;
  if pay.id is null then return 'pending'; end if;
  if pay.tender<>'stripe' or (incoming.record_id is not null and incoming.record_id<>pay.record_id) then return 'unmatched'; end if;

  -- Use the class-before-enrollment lock order shared by booking and rescheduling.
  select parent_id into locked_parent from public.app_records where id=pay.record_id and kind='enrollment';
  perform id from public.app_records where id=locked_parent and kind='session' for update;
  select * into item from public.app_records where id=pay.record_id for update;
  if item.kind='enrollment' and item.parent_id is distinct from locked_parent then return 'pending'; end if;
  select * into pay from public.app_payments where id=pay.id for update;
  if pay.id is null or item.id is null then return 'unmatched'; end if;
  wrong_owner:=(pay.checkout_contact_key is not null and pay.checkout_subject_id is distinct from item.customer_id) or
    (pay.payer_customer_id is not null and pay.payer_customer_id is distinct from item.customer_id);

  if incoming.category='refund' then
    if pay.paid_at is null or pay.provider_intent is null then return 'pending'; end if;
    if pay.provider_intent is distinct from incoming.intent or incoming.currency<>pay.currency
      or incoming.amount<pay.refunded or incoming.amount>pay.amount or
      (incoming.provider_customer is not null and pay.provider_customer is not null and incoming.provider_customer<>pay.provider_customer)
      then return 'unmatched'; end if;
    update public.app_payments set refunded=incoming.amount,
      status=case when incoming.amount=amount then 'refunded' else status end where id=pay.id;
    if not wrong_owner then
      select coalesce(sum(amount-refunded),0)::integer into paid_total from public.app_payments
        where record_id=item.id and status in ('paid','refunded');
      update public.app_records set data=data||jsonb_build_object('paid_cents',paid_total,
        'payment_status',case when exists(select 1 from public.app_payments where record_id=item.id and status='issue') then 'needs_review'
          when item.kind='pass' and item.status='ended' then 'ended'
          when item.kind='pass' and item.status='paused' then 'paused'
          when item.kind='pass' and item.status='overdue' then 'failed'
          when paid_total=0 then 'refunded' else 'partial' end),
        version=version+1,updated_at=now() where id=item.id;
    end if;
    insert into public.app_events(record_id,type,detail) values
      (item.id,'payment_refunded',jsonb_build_object('amount',incoming.amount,'payment',pay.id));
    return 'refunded';
  end if;

  -- Subscription-mode Checkout doesn't carry the first invoice's intent.
  -- Link the signed initial invoice to the original receipt, never a new one.
  if incoming.category='initial_invoice' then
    if pay.period is null or incoming.subscription is null or incoming.intent is null or incoming.checkout is null
      or incoming.checkout not like 'initial:%' then return 'unmatched'; end if;
    if pay.provider_subscription is null or pay.paid_at is null then return 'pending'; end if;
    if pay.provider_subscription<>incoming.subscription or incoming.amount<>pay.amount or incoming.currency<>pay.currency or
      (pay.provider_customer is not null and incoming.provider_customer is distinct from pay.provider_customer) or
      (pay.provider_intent is not null and pay.provider_intent<>incoming.intent) or
      exists(select 1 from public.app_payments where provider_intent=incoming.intent and id<>pay.id) then return 'unmatched'; end if;
    update public.app_payments set provider_intent=incoming.intent,provider_customer=coalesce(provider_customer,incoming.provider_customer)
      where id=pay.id;
    return 'linked';
  end if;

  if incoming.category in ('renewal','renewal_failed','subscription_ended') then
    if pay.period is null or incoming.subscription is null then return 'unmatched'; end if;
    if pay.provider_subscription is null or pay.status not in ('paid','refunded') or item.status='pending' then return 'pending'; end if;
    if pay.provider_subscription<>incoming.subscription then return 'unmatched'; end if;
    if (incoming.provider_customer is not null and pay.provider_customer is not null and incoming.provider_customer<>pay.provider_customer)
      or (incoming.category<>'subscription_ended' and incoming.currency<>pay.currency) then return 'unmatched'; end if;
    if wrong_owner then return 'pending'; end if;
    billing_cycle:=coalesce(incoming.cycle_at,incoming.occurred_at);
    if incoming.category='renewal' then
      if incoming.currency<>pay.currency or incoming.amount<0 or incoming.checkout is null
        or incoming.checkout not like 'renewal:%' then return 'unmatched'; end if;
      -- Older installations already have receipts for prior renewal invoices.
      if exists(select 1 from public.app_payments where provider_checkout=incoming.checkout) then return 'duplicate'; end if;
      previous_credit_cycle:=(item.data->>'last_credit_invoice_at')::bigint;
      if previous_credit_cycle is null and coalesce((item.data->>'credit_cycle')::integer,0)>0 then
        -- Legacy billing timestamps also track failed invoices. Prefer the
        -- successful renewal receipts and the last accepted renewal event.
        legacy_billing_time:=(item.data->>'last_billing_timestamp')::bigint;
        select max(extract(epoch from paid_at)::bigint) into previous_credit_cycle from public.app_payments
          where record_id=item.id and tender='stripe' and status in ('paid','refunded') and
            (provider_checkout like 'renewal:%' or provider_checkout like 'renewal-event:%');
        if exists(select 1 from public.app_events where record_id=item.id and type='renewal' and
          created_at=(item.data->>'last_billing_at')::timestamptz and detail->>'payment'=pay.id::text) then
          previous_credit_cycle:=greatest(previous_credit_cycle,legacy_billing_time);
        end if;
        -- A zero-dollar legacy cycle has an activity event but no receipt;
        -- its processing timestamp provides a conservative upper bound.
        select max(extract(epoch from created_at)::bigint) into legacy_zero_bound from public.app_events
          where record_id=item.id and type='renewal' and detail->>'amount'='0' and detail->>'payment'=pay.id::text;
        if legacy_zero_bound is not null then
          previous_credit_cycle:=greatest(previous_credit_cycle,least(legacy_zero_bound,legacy_billing_time));
        end if;
        previous_credit_cycle:=coalesce(previous_credit_cycle,legacy_billing_time);
        -- Old receipts don't carry the invoice creation time. A newer paid
        -- event with an overlapping invoice date cannot establish a new cycle.
        uncertain_legacy_cycle:=item.status not in ('cancelled','archived','ended') and
          (previous_credit_cycle is null or (billing_cycle<=previous_credit_cycle and
            incoming.occurred_at>coalesce(legacy_billing_time,previous_credit_cycle)));
      end if;
      insert into public.app_provider_events(provider,id,category) values('stripe_renewal',incoming.checkout,'renewal')
        on conflict do nothing;
      if not found then return 'duplicate'; end if;
      if incoming.amount>0 then
        insert into public.app_payments(record_id,purpose,amount,currency,status,provider_checkout,provider_intent,paid_at,
          checkout_subject_id,checkout_contact_key,provider_customer)
          values(item.id,'membership',incoming.amount,incoming.currency,'paid',incoming.checkout,incoming.intent,
            case when incoming.occurred_at>0 then to_timestamp(incoming.occurred_at) else now() end,
            item.customer_id,coalesce(pay.checkout_contact_key,''),incoming.provider_customer);
      end if;
      select coalesce(sum(amount-refunded),0)::integer,coalesce(bool_or(refunded>0),false) into paid_total,has_refund
        from public.app_payments where record_id=item.id and status in ('paid','refunded');
      if uncertain_legacy_cycle then
        update public.app_records set data=data||jsonb_build_object('paid_cents',paid_total,'payment_status','needs_review'),
          version=version+1,updated_at=now() where id=item.id;
        insert into public.app_events(record_id,type,detail) values(item.id,'renewal_needs_review',
          jsonb_build_object('amount',incoming.amount,'payment',pay.id));
        return 'needs_review';
      end if;
    end if;
    state:=case when incoming.category='renewal' then 'active'
      when incoming.category='subscription_ended' then 'ended' else 'overdue' end;
    priority:=case when incoming.category='renewal' then 2 when incoming.category='subscription_ended' then 3 else 1 end;
    advance_cycle:=incoming.category='renewal' and item.status not in ('cancelled','archived','ended') and
      billing_cycle>coalesce(previous_credit_cycle,-1);
    update_state:=item.status not in ('cancelled','archived','ended') and
      (incoming.category='subscription_ended' or billing_cycle>(item.data->>'last_billing_cycle_at')::bigint or
        ((item.data->>'last_billing_cycle_at' is null or billing_cycle=(item.data->>'last_billing_cycle_at')::bigint) and
          (incoming.occurred_at>coalesce((item.data->>'last_billing_timestamp')::bigint,0) or
            (incoming.occurred_at=coalesce((item.data->>'last_billing_timestamp')::bigint,0)
              and priority>=coalesce((item.data->>'last_billing_priority')::integer,0)))));
    if update_state or incoming.category='renewal' then
      update public.app_records set
        status=case when update_state and (status<>'paused' or state='ended') then state else status end,
        data=data || case when update_state then jsonb_build_object('payment_status',case
          when state='ended' then 'ended' when item.status='paused' then 'paused' when state='overdue' then 'failed'
          when exists(select 1 from public.app_payments where record_id=item.id and status='issue') then 'needs_review'
          when has_refund and paid_total=0 then 'refunded' when has_refund then 'partial' else 'paid' end,
          'last_billing_amount',incoming.amount,'last_billing_at',now(),
          'last_billing_timestamp',incoming.occurred_at,
          'last_billing_priority',priority,'last_billing_cycle_at',billing_cycle) else '{}'::jsonb end
          || case when incoming.category='renewal' then jsonb_build_object('paid_cents',paid_total) else '{}'::jsonb end
          || case when advance_cycle then jsonb_build_object('credit_cycle',
            coalesce((data->>'credit_cycle')::integer,0)+1,'last_credit_invoice_at',billing_cycle) else '{}'::jsonb end,
        version=version+1,updated_at=now() where id=item.id;
    end if;
    insert into public.app_events(record_id,type,detail)
      values(item.id,incoming.category,jsonb_build_object('amount',incoming.amount,'payment',pay.id));
    return state;
  end if;

  if incoming.checkout is null or (pay.provider_checkout is not null and pay.provider_checkout<>incoming.checkout)
    or exists(select 1 from public.app_payments where provider_checkout=incoming.checkout and id<>pay.id) then return 'unmatched'; end if;
  if incoming.category='expired' then
    if pay.status<>'open' then return 'already_processed'; end if;
    update public.app_payments set status='void',provider_checkout=incoming.checkout where id=pay.id;
    return 'void';
  end if;
  if incoming.category<>'paid' then return 'unmatched'; end if;
  if pay.status not in ('open','void') then return 'already_processed'; end if;
  if pay.payer_customer_id is not null and pay.provider_customer is null then return 'pending'; end if;
  select public.app_contact_link_key(data) into contact_key from public.app_records where id=item.customer_id for share;
  stale_checkout:=wrong_owner or pay.checkout_contact_key is distinct from coalesce(contact_key,'');
  perform id from public.app_records where id in (
    select resource_id from public.app_allocations where record_id=item.id
  ) order by id for update;
  if stale_checkout or pay.status='void' or incoming.amount<>pay.amount or incoming.currency<>pay.currency
    or (pay.period is not null and incoming.subscription is null)
    or (pay.payer_customer_id is not null and pay.provider_customer is distinct from incoming.provider_customer)
    or item.data->>'payment_status'='needs_review'
    or (item.kind='pass' and item.status in ('paused','overdue'))
    or (item.kind='enrollment' and (nullif(item.data->>'pass','') is not null or
      exists(select 1 from public.app_credit_uses where enrollment_id=item.id)))
    or item.status in ('cancelled','archived','expired','refunded','void','declined','ended') or item.hold_until<=clock_timestamp() then
    update public.app_payments set status='issue',provider_checkout=incoming.checkout,provider_intent=incoming.intent,
      provider_subscription=incoming.subscription,provider_customer=coalesce(provider_customer,incoming.provider_customer),
      paid_at=now() where id=pay.id;
    if not wrong_owner then
      update public.app_records set data=data||'{"payment_status":"needs_review"}',
        version=version+1,updated_at=now() where id=item.id;
    end if;
    insert into public.app_events(record_id,type,detail) values
      (item.id,'payment_needs_review',jsonb_build_object('payment',pay.id,'received',incoming.amount));
    return 'needs_review';
  end if;
  update public.app_payments set status='paid',provider_checkout=incoming.checkout,provider_intent=incoming.intent,
    provider_subscription=incoming.subscription,provider_customer=coalesce(provider_customer,incoming.provider_customer),
    paid_at=now() where id=pay.id;
  select coalesce(sum(amount-refunded),0)::integer into paid_total from public.app_payments
    where record_id=item.id and status='paid';
  update public.app_records set status=case when item.kind='enrollment' and status in ('checked_in','completed') and pay.target_status='reserved'
    then status else coalesce(pay.target_status,status) end,
    hold_until=case when pay.target_status in ('confirmed','reserved') then null else hold_until end,
    data=data||jsonb_build_object('paid_cents',paid_total,
      'payment_status',case when paid_total>=greatest(item.amount_cents,incoming.amount) then 'paid' else 'partial' end),
    version=version+1,updated_at=now() where id=item.id;
  if pay.target_status in ('confirmed','reserved') then
    update public.app_allocations set expires_at=null where record_id=item.id;
  end if;
  insert into public.app_events(record_id,type,detail) values
    (item.id,'payment_received',jsonb_build_object('amount',incoming.amount,'payment',pay.id));
  return 'paid';
end;
$$;
revoke all on function public.app_process_stripe_event(text) from public,anon,authenticated;
grant execute on function public.app_process_stripe_event(text) to service_role;

create function public.app_finish_stripe_event(p_id text)
returns text language plpgsql set search_path=public,pg_catalog as $$
declare
  result text;
begin
  if exists(select 1 from public.app_provider_events where provider='stripe' and id=p_id) then
    delete from public.app_stripe_pending_events where id=p_id;
    return 'duplicate';
  end if;
  result:=public.app_process_stripe_event(p_id);
  if result<>'pending' then
    insert into public.app_provider_events(provider,id,category,disposition)
      select 'stripe',id,category,result from public.app_stripe_pending_events where id=p_id on conflict do nothing;
    delete from public.app_stripe_pending_events where id=p_id;
  else
    update public.app_stripe_pending_events set last_attempt_at=clock_timestamp(),last_error_code=null where id=p_id;
  end if;
  return result;
exception when others then
  -- The subtransaction rolls back any partial payment effect. Retain the
  -- event and a non-sensitive error code for the next reconciliation run.
  update public.app_stripe_pending_events set last_attempt_at=clock_timestamp(),last_error_code=sqlstate where id=p_id;
  return 'pending';
end;
$$;
revoke all on function public.app_finish_stripe_event(text) from public,anon,authenticated;
grant execute on function public.app_finish_stripe_event(text) to service_role;

create function public.app_reconcile_stripe_pending(p_limit integer default 25)
returns integer language plpgsql set search_path=public,pg_catalog as $$
declare
  attempted text[] := '{}';
  candidate text;
  processed integer := 0;
begin
  perform pg_advisory_xact_lock(hashtextextended('studio:stripe-reconciliation',42));
  for n in 1..least(greatest(p_limit,0),50) loop
    select e.id into candidate from public.app_stripe_pending_events e
      where not e.id=any(attempted) and exists (
        select 1 from public.app_payments p where (e.payment_id=p.id or
          (e.payment_id is null and e.category='refund' and e.intent=p.provider_intent))
          and (case when e.category='refund' then p.paid_at is not null and p.provider_intent is not null
            when e.category='initial_invoice' then p.provider_subscription is not null and p.paid_at is not null
            when e.category in ('renewal','renewal_failed','subscription_ended') then
              (p.provider_subscription is not null and p.status in ('paid','refunded')) or p.period is null
            when e.category='paid' then p.payer_customer_id is null or p.provider_customer is not null
            else true end)
      ) order by e.last_attempt_at nulls first,e.occurred_at,e.received_at,e.id limit 1;
    exit when not found;
    attempted:=array_append(attempted,candidate);
    if public.app_finish_stripe_event(candidate)<>'pending' then processed:=processed+1; end if;
  end loop;
  return processed;
end;
$$;
revoke all on function public.app_reconcile_stripe_pending(integer) from public,anon,authenticated;
grant execute on function public.app_reconcile_stripe_pending(integer) to service_role;

drop function public.app_apply_payment(text,uuid,text,integer,text,text,text,text,bigint);
create function public.app_apply_payment(p_event_id text,p_payment uuid,p_category text,p_amount integer,
  p_currency text,p_checkout text,p_intent text,p_subscription text,p_occurred_at bigint default 0,
  p_record uuid default null,p_provider_customer text default null,p_cycle_at bigint default null)
returns text language plpgsql set search_path=public,pg_catalog as $$
declare
  result text;
begin
  perform pg_advisory_xact_lock(hashtextextended('studio:stripe-reconciliation',42));
  if exists(select 1 from public.app_provider_events where provider='stripe' and id=p_event_id) then return 'duplicate'; end if;
  insert into public.app_stripe_pending_events(id,payment_id,record_id,category,amount,currency,checkout,intent,
    subscription,occurred_at,provider_customer,cycle_at)
    values(p_event_id,p_payment,p_record,p_category,p_amount,p_currency,p_checkout,p_intent,p_subscription,p_occurred_at,p_provider_customer,p_cycle_at)
    on conflict do nothing;
  result:=public.app_finish_stripe_event(p_event_id);
  if result in ('paid','needs_review','linked','active','overdue','ended') then
    perform public.app_reconcile_stripe_pending(25);
  end if;
  return result;
end;
$$;
revoke all on function public.app_apply_payment(text,uuid,text,integer,text,text,text,text,bigint,uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.app_apply_payment(text,uuid,text,integer,text,text,text,text,bigint,uuid,text,bigint) to service_role;
