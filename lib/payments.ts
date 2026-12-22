import Stripe from "stripe";
import type { AppRecord, Charge, PaymentPurpose, Profile } from "./model";
import { admin, appOrigin, first, integrationsMode, must } from "./database";
import { allowedPayments,isBillingPayer } from "./payment-rules";
import { assertManager, assertReader, entityFor, recordById } from "./records";
import { AppError,uuid } from "./validation";
import { portalRecord,tokenHash } from "./intake";
import { isLinkedMember,isOperator } from "./model";

function stripeClient() {
  const key = integrationsMode() === "demo" ? "sk_test_local" : process.env.STRIPE_SECRET_KEY;
  if (!key) throw new AppError("Stripe is not connected. See the deployment guide.",503,"PAYMENTS_DISABLED");
  return new Stripe(key,{timeout:12000,maxNetworkRetries:1});
}

function webhookSecret() {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret) throw new AppError("The Stripe webhook secret is missing.",503,"CONFIG");
  return secret;
}

function identifier(input: string | {id:string} | null | undefined) {
  return typeof input === "string" ? input : input?.id ?? null;
}

async function authorizedRecord(id: string | undefined, token: string | undefined, profile: Profile | undefined) {
  const db = admin();
  if (token) return portalRecord(db,token);
  if (!id || !profile) throw new AppError("Open a customer link or sign in.",401);
  if (!isOperator(profile) && profile.role!=="customer") throw new AppError("This account cannot collect payments.",403);
  const target = await recordById(db,id);
  assertReader(profile,target);
  return target;
}

export async function beginCheckout(
  input: {id?:string;token?:string;purpose:PaymentPurpose},
  profile?: Profile,
) {
  const row = await authorizedRecord(input.id,input.token,profile);
  const mode = integrationsMode();
  if (mode === "disabled") throw new AppError("Online payments are off for this installation.",503,"PAYMENTS_DISABLED");
  const rule = allowedPayments(entityFor(row.kind),row).find(({purpose}) => purpose === input.purpose);
  if (!rule) throw new AppError("This charge is no longer available.",409,"PAYMENT");
  const cadence = rule.period && row.data[rule.period];
  const period = cadence === "month" || cadence === "year" ? cadence : null;
  const db = admin();
  const stripe = stripeClient();
  if (mode !== "demo") webhookSecret();
  const payer=period && row.kind==="pass" && isLinkedMember(profile,row)?profile:undefined;
  let payerEmail:string|undefined;
  if (payer && mode==="live") {
    const account=await db.auth.admin.getUserById(payer.id);
    if (account.error || !account.data.user?.email_confirmed_at || !account.data.user.email) {
      throw new AppError("Confirm your account email or ask the studio to help with billing.",403,"ACCESS");
    }
    payerEmail=account.data.user.email;
  }
  const charge = first(must(await db.rpc("app_begin_payment",{
    p_record:row.id,p_version:row.version,p_purpose:rule.purpose,p_amount:rule.amount,
    p_period:period,p_target:rule.target ?? null,p_payer:payer?.id??null,
    p_portal_token_hash:input.token?tokenHash(input.token):null,
  })) as Charge | Charge[]);
  let providerCustomer=charge.provider_customer;
  if (charge.payer_profile_id && !providerCustomer) {
    providerCustomer=mode==="demo"?"cus_demo_"+charge.id:(await stripe.customers.create({
      email:payerEmail,metadata:{payment_id:charge.id},
    },{idempotencyKey:"cybergenie-payer-"+charge.id})).id;
    must(await db.from("app_payments").update({provider_customer:providerCustomer}).eq("id",charge.id).is("provider_customer",null));
  }
  if (mode === "demo") return {payment:charge.id,amount:charge.amount,mode:"demo" as const,url:null};
  if (charge.checkout_url) return {payment:charge.id,amount:charge.amount,mode:"stripe" as const,url:charge.checkout_url};
  const returnTo = appOrigin() + (input.token ? "/portal/" + input.token : "/workspace?record=" + row.id);
  const chargeMetadata = {payment_id:charge.id,record_id:row.id};
  const session = await stripe.checkout.sessions.create({
    mode:period ? "subscription" : "payment",
    success_url:returnTo,
    cancel_url:returnTo,
    metadata:chargeMetadata,
    client_reference_id:row.id,
    ...(providerCustomer?{customer:providerCustomer}:{}),
    ...(period ? {subscription_data:{metadata:chargeMetadata}} : {
      payment_intent_data:{metadata:chargeMetadata},
    }),
    line_items:[{quantity:1,price_data:{
      currency:"usd",unit_amount:charge.amount,product_data:{name:row.title},
      ...(period ? {recurring:{interval:period}} : {}),
    }}],
  },{idempotencyKey:"cybergenie-checkout-" + charge.id}).catch(() => {
    throw new AppError("Stripe could not start checkout. Try again shortly.",502,"PROVIDER");
  });
  if (!session.url) throw new AppError("Stripe returned no checkout link.",502,"PROVIDER");
  must(await db.from("app_payments").update({provider_checkout:session.id,checkout_url:session.url}).eq("id",charge.id));
  return {payment:charge.id,amount:charge.amount,mode:"stripe" as const,url:session.url};
}

type PaymentEvent = {
  payment: string|null;
  record: string|null;
  category: string;
  amount: number;
  currency: string;
  checkout: string | null;
  intent: string | null;
  subscription: string | null;
  providerCustomer: string|null;
  timestamp: number;
  cycleAt?:number|null;
};

async function applyPaymentEvent(id: string, payload: PaymentEvent) {
  const db = admin();
  return must(await db.rpc("app_apply_payment",{
    p_event_id:id,p_payment:payload.payment,p_category:payload.category,p_amount:payload.amount,
    p_currency:payload.currency,p_checkout:payload.checkout,p_intent:payload.intent,p_subscription:payload.subscription,p_occurred_at:payload.timestamp,
    p_record:payload.record,p_provider_customer:payload.providerCustomer,p_cycle_at:payload.cycleAt??null,
  })) as string;
}

function metadataTarget(metadata?:Stripe.Metadata|null) {
  const payment=uuid.safeParse(metadata?.payment_id);
  const record=uuid.optional().safeParse(metadata?.record_id);
  return payment.success && record.success?{payment:payment.data,record:record.data??null}:null;
}

export async function handleStripeWebhook(raw: string, signature: string) {
  let event: Stripe.Event;
  try {
    event = stripeClient().webhooks.constructEvent(raw,signature,webhookSecret());
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError("Invalid Stripe signature.",400,"SIGNATURE");
  }
  const empty: Omit<PaymentEvent,"payment"|"category"> = {
    record:null,amount:0,currency:"usd",checkout:null,intent:null,subscription:null,providerCustomer:null,timestamp:event.created ?? 0,
  };
  if (event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded" ||
    event.type === "checkout.session.expired") {
    const session = event.data.object;
    const target=metadataTarget(session.metadata);
    if (!target || target.record && session.client_reference_id && target.record!==session.client_reference_id ||
      (event.type !== "checkout.session.expired" && session.payment_status !== "paid")) return "ignored";
    return applyPaymentEvent(event.id,{
      ...target,category:event.type === "checkout.session.expired" ? "expired" : "paid",
      amount:session.amount_total ?? 0,currency:session.currency ?? "",checkout:session.id,
      intent:identifier(session.payment_intent),subscription:identifier(session.subscription),
      providerCustomer:identifier(session.customer),timestamp:event.created ?? 0,
    });
  }
  if (event.type === "charge.refunded") {
    const charge = event.data.object;
    const intent = identifier(charge.payment_intent);
    if (!intent) return "ignored";
    return applyPaymentEvent(event.id,{...empty,payment:null,category:"refund",amount:charge.amount_refunded,
      currency:charge.currency??"",intent,providerCustomer:identifier(charge.customer)});
  }
  if (event.type === "invoice.paid" || event.type === "invoice.payment_failed") {
    const invoice = event.data.object;
    const details = invoice.parent?.subscription_details;
    const firstInvoice=invoice.billing_reason==="subscription_create" && event.type==="invoice.paid";
    if (!details || (!firstInvoice && invoice.billing_reason !== "subscription_cycle")) return "ignored";
    const subscription = identifier(details.subscription);
    const target=metadataTarget(details.metadata);
    if (!target || !subscription) return "ignored";
    let periodIntent:string|null=null;
    if(event.type==="invoice.paid"&&invoice.amount_paid>0) {
      const payments=invoice.payments && !invoice.payments.has_more?invoice.payments.data:
        integrationsMode()==="live"?(await stripeClient().invoicePayments.list({invoice:invoice.id,status:"paid",limit:20})).data:[];
      const paid=payments.filter(row=>row.status==="paid"&&row.amount_paid===invoice.amount_paid&&row.currency===invoice.currency&&
        identifier(row.invoice)===invoice.id&&row.payment.type==="payment_intent");
      if(paid.length===1)periodIntent=identifier(paid[0].payment.payment_intent??null);
    }
    return applyPaymentEvent(event.id,{...empty,...target,subscription,checkout:(firstInvoice?"initial:":"renewal:")+invoice.id,intent:periodIntent,
      category:firstInvoice?"initial_invoice":event.type === "invoice.paid" ? "renewal" : "renewal_failed",
      amount:invoice.amount_paid,currency:invoice.currency,providerCustomer:identifier(invoice.customer),cycleAt:invoice.created||empty.timestamp});
  }
  if (event.type === "customer.subscription.deleted") {
    const sub = event.data.object;
    const target=metadataTarget(sub.metadata);
    if (!target) return "ignored";
    return applyPaymentEvent(event.id,{...empty,...target,category:"subscription_ended",subscription:sub.id,providerCustomer:identifier(sub.customer)});
  }
  return "ignored";
}

export async function completeDemoPayment(input: {payment:string;id?:string;token?:string},profile?:Profile) {
  if (integrationsMode() !== "demo") throw new AppError("This action is available in the local demo.",404);
  const row = await authorizedRecord(input.id,input.token,profile);
  const db = admin();
  const payment = first(must(await db.from("app_payments").select("*").eq("id",input.payment)
    .eq("record_id",row.id).maybeSingle()) as Charge|null);
  if (payment.payer_customer_id && !isBillingPayer(row,payment,profile)) {
    throw new AppError("Use the account that started this checkout.",403,"ACCESS");
  }
  const now=Math.floor(Date.now()/1000), intent="pi_test_"+payment.id, subscription="sub_test_"+payment.id;
  const metadata={payment_id:payment.id,record_id:row.id};
  const raw = JSON.stringify({
    id:"evt_demo_"+payment.id,type:"checkout.session.completed",created:now,
    data:{object:{id:"cs_test_"+payment.id,amount_total:payment.amount,currency:"usd",payment_status:"paid",
      payment_intent:payment.period?null:intent,subscription:payment.period?subscription:null,
      customer:payment.provider_customer??null,client_reference_id:row.id,metadata}},
  });
  const signature = stripeClient().webhooks.generateTestHeaderString({payload:raw,secret:webhookSecret()});
  const result=await handleStripeWebhook(raw,signature);
  if (payment.period) {
    const invoice="in_test_"+payment.id;
    const paid=JSON.stringify({id:"evt_initial_"+payment.id,type:"invoice.paid",created:now,data:{object:{id:invoice,created:now,
      billing_reason:"subscription_create",amount_paid:payment.amount,currency:"usd",customer:payment.provider_customer??null,
      parent:{subscription_details:{subscription,metadata}},payments:{has_more:false,data:[{status:"paid",amount_paid:payment.amount,
        currency:"usd",invoice,payment:{type:"payment_intent",payment_intent:intent}}]}}}});
    await handleStripeWebhook(paid,stripeClient().webhooks.generateTestHeaderString({payload:paid,secret:webhookSecret()}));
  }
  return {result};
}

export async function refundPayment(record: AppRecord,paymentId:string,requested:number | undefined,profile:Profile) {
  assertManager(profile);
  assertReader(profile,record);
  const db = admin();
  const charge = first(must(await db.from("app_payments").select("*").eq("id",paymentId)
    .eq("record_id",record.id).maybeSingle()) as Charge|null);
  const remainder = charge.amount - charge.refunded;
  const amount = requested ?? remainder;
  if (!charge.provider_intent || !["paid","issue"].includes(charge.status) || amount < 1 || amount > remainder) {
    throw new AppError("This payment cannot be refunded for that amount.",409);
  }
  const mode = integrationsMode();
  if (mode === "demo") {
    const raw = JSON.stringify({id:"evt_refund_"+charge.id+"_"+(charge.refunded+amount),type:"charge.refunded",created:Math.floor(Date.now()/1000),
      data:{object:{amount_refunded:charge.refunded+amount,payment_intent:charge.provider_intent,currency:charge.currency,
        customer:charge.provider_customer??null}}});
    const signature = stripeClient().webhooks.generateTestHeaderString({payload:raw,secret:webhookSecret()});
    return {status:await handleStripeWebhook(raw,signature)};
  }
  if (mode !== "live") throw new AppError("Payments are disabled.",503);
  const stripe = stripeClient();
  const refund = await stripe.refunds.create({payment_intent:charge.provider_intent,amount},{
    idempotencyKey:"cybergenie-refund-"+charge.id+"-"+charge.refunded+"-"+amount,
  }).catch(() => { throw new AppError("Stripe could not start the refund.",502,"PROVIDER"); });
  must(await db.from("app_events").insert({record_id:record.id,actor_id:profile.id,type:"refund_requested",
    detail:{amount,provider_status:refund.status}}));
  return {status:"requested"};
}


export async function manageSubscription(
  input:{id?:string;token?:string;command:"portal"|"pause"|"resume"|"cancel"},
  profile?:Profile,
) {
  const row = await authorizedRecord(input.id,input.token,profile);
  if (row.kind !== "pass") throw new AppError("Select a membership.");
  if (input.command !== "portal") {
    if (!profile) throw new AppError("Staff can manage this subscription.",403);
    assertManager(profile);
  }
  const db = admin();
  const charge = first(must(await db.from("app_payments").select("*").eq("record_id",row.id)
    .not("provider_subscription","is",null).eq("status","paid")
    .order("created_at",{ascending:false}).limit(1).maybeSingle()) as Charge|null);
  const providerId = charge.provider_subscription!;
  const mode = integrationsMode();
  if (mode !== "live" && mode !== "demo") throw new AppError("Payments are disabled.",503);
  const next = {pause:"paused",resume:"active",cancel:"ended",portal:row.status}[input.command];
  if (input.command === "portal") {
    if (!isBillingPayer(row,charge,profile)) throw new AppError("Contact the studio for billing assistance.",403,"ACCESS");
    if (mode === "demo") return {status:"demo",url:null};
    const stripe = stripeClient();
    const sub = await stripe.subscriptions.retrieve(providerId);
    const customer = identifier(sub.customer);
    if (!customer || customer!==charge.provider_customer) throw new AppError("Contact the studio for billing assistance.",403,"ACCESS");
    const portal = await stripe.billingPortal.sessions.create({customer,
      return_url:appOrigin() + (input.token ? "/portal/"+input.token : "/workspace?record="+row.id)});
    return {status:"opened",url:portal.url};
  }
  if (row.status === "ended" || input.command === "pause" && row.status !== "active" ||
    input.command === "resume" && row.status !== "paused") throw new AppError("This action is unavailable in the current status.",409);
  if (mode === "live") {
    const stripe = stripeClient();
    if (input.command === "cancel") {
      await stripe.subscriptions.cancel(providerId);
    } else {
      await stripe.subscriptions.update(providerId,{pause_collection:input.command === "pause" ? {behavior:"void"} : ""},{
        idempotencyKey:"membership-"+charge.id+"-"+input.command+"-"+row.version,
      });
    }
  }
  const result = must(await db.from("app_records").update({status:next,version:row.version+1,
    data:{...row.data,payment_status:next === "ended" ? "ended" : next === "paused" ? "paused" : "paid"},
    updated_at:new Date().toISOString()}).eq("id",row.id).eq("version",row.version).select("id"));
  if (!result?.length && input.command !== "cancel") {
    throw new AppError("Stripe accepted the change. Refresh the membership before making another update.",409,"STALE");
  }
  must(await db.from("app_events").insert({record_id:row.id,actor_id:profile?.id ?? null,
    type:"subscription_"+input.command,detail:{target:next,simulated:mode === "demo"}}));
  return {status:next,url:null};
}
