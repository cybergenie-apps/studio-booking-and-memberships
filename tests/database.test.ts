import assert from "node:assert/strict";
import { createHash,randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { loadEnvFile } from "node:process";
import { createClient } from "@supabase/supabase-js";
import { admin, first, integrationsMode, must, publicConfig } from "../lib/database";
import { definition } from "../lib/definition";
import type { AppRecord, Charge } from "../lib/model";

loadEnvFile(".env.local");
assert.equal(integrationsMode(),"demo","Tests require a loopback database with synthetic data.");
const fixture = JSON.parse(readFileSync("artifacts/demo.json","utf8")) as {
  ids:Record<string,string>;ownerEmail:string;guestEmail:string;scopedEmail:string;password:string;
  unusedAt:string;unusedEnd:string;
};
const db = admin();
const url = publicConfig();
const newClient = () => createClient(url.url,url.key,{auth:{persistSession:false,autoRefreshToken:false}});
const guest = newClient();
const staff = newClient();
const anon = newClient();
const auth = await guest.auth.signInWithPassword({email:fixture.guestEmail,password:fixture.password});
assert.equal(auth.error,null,"A synthetic customer can use Supabase Auth.");
assert.equal((await staff.auth.signInWithPassword({email:fixture.scopedEmail,password:fixture.password})).error,null);
assert.deepEqual(must(await guest.from("app_records").select("id")),[],"Customers use the filtered API, not raw sensitive records.");
assert.deepEqual(must(await staff.from("app_records").select("id").eq("id",fixture.ids.remote)),[]);
assert.ok((await anon.from("app_records").select("id")).error,"Anonymous callers cannot read application records.");
const unauthorized = await guest.rpc("app_save_record",{p_actor:null,p_row:{id:randomUUID(),kind:"job",title:"Guest write",status:"new"}});
assert.ok(unauthorized.error,"Authenticated customers cannot directly invoke privileged mutation.");
console.log("✓ Migrations, authentication, row access, and restricted RPCs");

{
  const phone = "+14155550116";
  const initialStop = "2026-11-27T10:00:00Z";
  const event = (active:boolean, occurredAt:string|null) => ({
    p_phone:phone, p_message_sid:"SM"+randomUUID().replaceAll("-",""), p_active:active, p_occurred_at:occurredAt,
  });
  const start = event(false,"2026-11-27T10:01:00Z");
  const olderStop = event(true,initialStop);
  const sameSecondStop = event(true,start.p_occurred_at);
  const sameSecondStart = event(false,start.p_occurred_at);
  const verifiedStart = event(false,"2026-11-27T10:02:00Z");
  const unverifiedStart = event(false,null);
  const unverifiedStop = event(true,null);
  const apply = async (value: ReturnType<typeof event>) => must(await db.rpc("app_apply_twilio_sms_consent",value));
  const active = async () => first(must(await db.from("app_sms_opt_out").select("active").eq("phone",phone).single())).active;
  try {
    must(await db.from("app_sms_opt_out").insert({phone,recorded_at:initialStop}));
    assert.equal(await active(),true,"Existing opt-outs are active.");
    assert.ok((await guest.rpc("app_apply_twilio_sms_consent",start)).error);
    assert.ok((await db.rpc("app_apply_twilio_sms_consent",unverifiedStart)).error);
    await apply(start);
    assert.equal(await active(),false,"A newer verified START lifts the Twilio block.");
    await apply(olderStop);
    assert.equal(await active(),false,"An older STOP cannot clear newer re-consent.");
    await Promise.all([apply(sameSecondStop),apply(sameSecondStart)]);
    assert.equal(await active(),true,"STOP wins a tie between events in the same second.");
    await apply(start);
    assert.equal(await active(),true,"Retrying the same START cannot undo a later STOP.");
    await apply(verifiedStart);
    await apply(sameSecondStop);
    assert.equal(await active(),false,"Retrying the same STOP preserves newer re-consent.");
    await apply(unverifiedStop);
    assert.equal(await active(),true,"STOP still blocks texts when Twilio message lookup is unavailable.");
  } finally {
    must(await db.from("app_sms_opt_out").delete().eq("phone",phone));
    must(await db.from("app_provider_events").delete().eq("provider","twilio_sms_consent")
      .in("id",[start,olderStop,sameSecondStop,sameSecondStart,verifiedStart,unverifiedStart,unverifiedStop].map(({p_message_sid}) => p_message_sid)));
  }
  console.log("✓ Twilio consent ordering, duplicate events, and access checks");
}

{
  const id=randomUUID();
  try {
    must(await db.from("app_records").insert({id,kind:"customer",title:"Synthetic consent",status:"active",
      data:{phone:"+14155550122",sms_consent:false}}));
    const invalid=await db.from("app_records").update({data:{phone:"+14155550122",sms_consent:true}}).eq("id",id);
    assert.match(invalid.error?.message??"",/^CONSENT:/,"Bare consent cannot authorize a number.");
  } finally {
    must(await db.from("app_records").delete().eq("id",id));
  }
  console.log("✓ SMS consent requires number-specific evidence");
}

const resource = first(must(await db.from("app_records").insert({kind:"resource",title:"Synthetic race room",
  status:"active",data:{capacity:1}}).select("*").single()) as AppRecord|null);
const idA = randomUUID();
const idB = randomUUID();
const body = (id:string,title:string,hold?:string) => ({
  p_actor:null,p_row:{id,kind:"test_booking",title,status:"pending",version:0,starts_at:fixture.unusedAt,
    ends_at:fixture.unusedEnd,hold_until:hold ?? null,amount_cents:7500},p_resources:[resource.id],p_quantity:1,
});
const hold = new Date(Date.now()+1800000).toISOString();
const results = await Promise.all([
  db.rpc("app_save_record",body(idA,"Concurrent visitor A",hold)),
  db.rpc("app_save_record",body(idB,"Concurrent visitor B",hold)),
]);
try {
  assert.equal(results.filter(({error})=>error===null).length,1);
  assert.match(results.find(({error})=>error)?.error?.message ?? "",/CAPACITY:/);
  const winner = first(results.find(({error})=>!error)!.data as AppRecord|AppRecord[]);
  const charge = first(must(await db.rpc("app_begin_payment",{p_record:winner.id,p_version:winner.version,
    p_purpose:"booking",p_amount:7500,p_period:null,p_target:"confirmed"})) as Charge|Charge[]);
  const past = new Date(Date.now()-60000).toISOString();
  must(await db.from("app_records").update({hold_until:past}).eq("id",winner.id));
  must(await db.from("app_allocations").update({expires_at:past}).eq("record_id",winner.id));
  const nextId = winner.id===idA ? idB:idA;
  const next = first(must(await db.rpc("app_save_record",body(nextId,"New visitor",hold))) as AppRecord|AppRecord[]);
  const event = {p_event_id:"evt_database_"+charge.id,p_payment:charge.id,p_category:"paid",
    p_amount:7500,p_currency:"usd",p_checkout:"checkout_fixture",p_intent:"intent_fixture",p_subscription:null};
  assert.equal(must(await db.rpc("app_apply_payment",event)),"needs_review");
  assert.equal(must(await db.rpc("app_apply_payment",event)),"duplicate");
  const confirmed = first(must(await db.from("app_records").select("*").eq("id",winner.id).single()) as AppRecord|null);
  assert.equal(confirmed.status,"pending");
  assert.equal(confirmed.data.payment_status,"needs_review");
  assert.equal(next.status,"pending");
  must(await db.from("app_provider_events").delete().eq("id",event.p_event_id));
  must(await db.from("app_payments").delete().eq("id",charge.id));
} finally {
  must(await db.from("app_records").delete().in("id",[idA,idB]));
  must(await db.from("app_records").delete().eq("id",resource.id));
}
console.log("✓ Concurrent capacity, expired-hold reconciliation, and idempotent payment events");


if (definition.slug === "studio-booking") {
  const passId = randomUUID();
  const bookingId = randomUUID();
  const currentVisit = randomUUID();
  const renewalId = "evt_renewal_" + passId;
  const failedId = "evt_failed_" + passId;
  const delayedId = "evt_delayed_renewal_" + passId;
  const olderId = "evt_older_renewal_" + passId;
  must(await db.from("app_records").insert({id:passId,kind:"pass",title:"Synthetic membership cycle",status:"active",
    customer_id:fixture.ids.member,data:{credits:5}}));
  must(await db.rpc("app_save_record",{p_actor:null,p_row:{id:bookingId,kind:"enrollment",title:"Synthetic previous-cycle visit",
    status:"checked_in",version:0,customer_id:fixture.ids.member,data:{pass:passId}},p_credit:passId}));
  const charge = first(must(await db.from("app_payments").insert({record_id:passId,purpose:"membership",amount:5000,
    currency:"usd",status:"paid",period:"month",provider_subscription:"sub_cycle_fixture"}).select("*").single()) as Charge|null);
  try {
    const next = {p_event_id:renewalId,p_payment:charge.id,p_category:"renewal",p_amount:5000,p_currency:"usd",
      p_checkout:"renewal:"+renewalId,p_intent:"pi_yearly_"+passId,p_subscription:"sub_cycle_fixture",p_occurred_at:10};
    assert.equal(must(await db.rpc("app_apply_payment",next)),"active");
    assert.equal(must(await db.rpc("app_apply_payment",next)),"duplicate");
    const renewed = first(must(await db.from("app_records").select("*").eq("id",passId).single()) as AppRecord|null);
    assert.equal(renewed.data.credit_cycle,1);
    const period=must(await db.from("app_payments").select("amount,status,provider_intent").eq("provider_checkout",next.p_checkout).single());
    assert.ok(period);
    assert.equal(period.amount,5000);
    assert.equal(period.provider_intent,next.p_intent);
    assert.deepEqual(must(await db.from("app_credit_uses").select("enrollment_id").eq("pass_id",passId).eq("cycle",1)),[]);
    must(await db.rpc("app_save_record",{p_actor:null,p_row:{id:currentVisit,kind:"enrollment",title:"Synthetic current-cycle visit",
      status:"checked_in",version:0,customer_id:fixture.ids.member,data:{pass:passId}},p_credit:passId}));
    assert.equal(must(await db.rpc("app_apply_payment",{...next,p_event_id:olderId,p_checkout:"renewal:"+olderId,
      p_intent:"pi_older_"+passId,p_occurred_at:5})),"active");
    const now=first(must(await db.from("app_records").select("data").eq("id",passId).single()));
    assert.equal(now.data.credit_cycle,1);
    assert.equal(first(must(await db.from("app_credit_uses").select("cycle").eq("enrollment_id",currentVisit).single())).cycle,1);
    assert.equal(now.data.paid_cents,15000);
    assert.equal(must(await db.rpc("app_apply_payment",{...next,p_event_id:failedId,p_category:"renewal_failed",p_occurred_at:20})),"overdue");
    const failed = first(must(await db.from("app_records").select("*").eq("id",passId).single()) as AppRecord|null);
    assert.equal(failed.status,"overdue");
    assert.equal(must(await db.rpc("app_apply_payment",{...next,p_event_id:delayedId,p_checkout:"renewal:"+delayedId,
      p_intent:"pi_delayed_"+passId,p_occurred_at:15})),"active");
    const delayed=first(must(await db.from("app_records").select("*").eq("id",passId).single()) as AppRecord|null);
    assert.equal(delayed.status,"overdue");
    assert.equal(delayed.data.credit_cycle,2);
    assert.equal(must(await db.rpc("app_apply_payment",{...next,p_event_id:delayedId,p_checkout:"renewal:"+delayedId,
      p_intent:"pi_delayed_"+passId,p_occurred_at:15})),"duplicate");
  } finally {
    must(await db.from("app_provider_events").delete().in("id",[renewalId,failedId,delayedId,olderId,"renewal:"+renewalId,"renewal:"+delayedId,"renewal:"+olderId]));
    must(await db.from("app_records").delete().in("id",[bookingId,currentVisit]));
    must(await db.from("app_payments").delete().eq("record_id",passId));
    must(await db.from("app_records").delete().eq("id",passId));
  }
  console.log("✓ Recurring membership renewal resets credits and failed billing marks the pass overdue");
}

{
  const states:unknown[]=[];
  for(const reverse of [false,true]) {
    const id=randomUUID();
    const receipt="fixture:"+id;
    const ids=[receipt+":initial",receipt+":refund",receipt+":renewal","renewal:"+receipt];
    try {
      must(await db.from("app_records").insert({id,kind:"pass",title:"Synthetic payment order",status:"pending",
        customer_id:fixture.ids.member,amount_cents:2500,data:{credits:5,period:"month"}}));
      const charge=first(must(await db.rpc("app_begin_payment",{p_record:id,p_version:1,p_purpose:"membership",p_amount:2500,
        p_period:"month",p_target:"active"})) as Charge|Charge[]);
      const common={p_payment:charge.id,p_currency:"usd",p_subscription:"sub_"+id};
      must(await db.rpc("app_apply_payment",{...common,p_event_id:ids[0],p_category:"paid",p_amount:2500,
        p_checkout:"cs_"+id,p_intent:"pi_"+id,p_occurred_at:10}));
      const refund=()=>db.rpc("app_apply_payment",{...common,p_payment:null,p_subscription:null,p_event_id:ids[1],
        p_category:"refund",p_amount:1000,p_checkout:null,p_intent:"pi_"+id,p_occurred_at:20});
      const renewal=()=>db.rpc("app_apply_payment",{...common,p_event_id:ids[2],p_category:"renewal",p_amount:2500,
        p_checkout:ids[3],p_intent:"pi_renewal_"+id,p_occurred_at:30,p_cycle_at:30});
      if(reverse){must(await renewal());must(await refund());}else{must(await refund());must(await renewal());}
      const item=first(must(await db.from("app_records").select("status,data").eq("id",id).single()));
      states.push([item.status,item.data.payment_status,item.data.paid_cents,item.data.credit_cycle]);
    } finally {
      must(await db.from("app_provider_events").delete().in("id",ids));
      must(await db.from("app_payments").delete().eq("record_id",id));
      must(await db.from("app_records").delete().eq("id",id));
    }
  }
  assert.deepEqual(states,[["active","partial",4000,1],["active","partial",4000,1]]);
  console.log("✓ Renewal and refund delivery orders converge on the same payment balance");
}

for(const scenario of [
  {status:"overdue",paymentStatus:"failed",cycle:1,priorPaid:10,lastBilling:20,created:19,paid:25,expected:"active",nextCycle:2},
  {status:"overdue",paymentStatus:"failed",cycle:1,priorPaid:30,lastBilling:35,created:20,paid:40,expected:"needs_review",nextCycle:1},
  {status:"overdue",paymentStatus:"failed",cycle:1,priorPaid:30,lastBilling:50,created:20,paid:40,expected:"needs_review",nextCycle:1},
  {status:"active",paymentStatus:"paid",cycle:2,priorPaid:100,lastBilling:300,created:200,paid:250,expected:"needs_review",nextCycle:2},
]) {
  const id=randomUUID(),event="evt_legacy_cycle_"+id,invoice="renewal:"+id;
  const legacyAt=new Date(scenario.lastBilling*1000).toISOString();
  try {
    must(await db.from("app_records").insert({id,kind:"pass",title:"Synthetic earlier billing record",status:scenario.status,
      customer_id:fixture.ids.member,amount_cents:2500,data:{credits:5,period:"month",credit_cycle:scenario.cycle,
        last_billing_timestamp:scenario.lastBilling,last_billing_at:legacyAt,payment_status:scenario.paymentStatus}}));
    const initial=first(must(await db.from("app_payments").insert({record_id:id,purpose:"membership",amount:2500,currency:"usd",
      status:"paid",period:"month",provider_subscription:"sub_"+id,paid_at:new Date(1000).toISOString()}).select("id").single()));
    must(await db.from("app_payments").insert({record_id:id,purpose:"membership",amount:2500,currency:"usd",status:"paid",
      provider_checkout:"renewal:previous_"+id,paid_at:new Date(scenario.priorPaid*1000).toISOString()}));
    if(scenario.cycle===2) must(await db.from("app_events").insert({record_id:id,type:"renewal",created_at:legacyAt,
      detail:{amount:0,payment:initial.id}}));
    assert.equal(must(await db.rpc("app_apply_payment",{p_event_id:event,p_payment:initial.id,p_record:id,p_category:"renewal",
      p_amount:2500,p_currency:"usd",p_checkout:invoice,p_intent:"pi_"+id,p_subscription:"sub_"+id,
      p_occurred_at:scenario.paid,p_cycle_at:scenario.created})),scenario.expected);
    const renewed=first(must(await db.from("app_records").select("status,data").eq("id",id).single()));
    assert.equal(renewed.status,scenario.expected==="needs_review"?scenario.status:"active");
    assert.equal(renewed.data.credit_cycle,scenario.nextCycle);assert.equal(renewed.data.paid_cents,7500);
    if(scenario.expected==="needs_review") assert.equal(renewed.data.payment_status,"needs_review");
  } finally {
    must(await db.from("app_provider_events").delete().in("id",[event,invoice]));
    must(await db.from("app_payments").delete().eq("record_id",id));
    must(await db.from("app_records").delete().eq("id",id));
  }
}
console.log("✓ Legacy renewal ordering preserves known cycles and retains ambiguous receipts for review");

{
  const id=randomUUID(),pass=randomUUID(),event="evt_late_attendance_"+id;
  const draft=(version:number,status:string,amount:number,withPass=false)=>({id,kind:"enrollment",title:"Synthetic drop-in visit",version,status,
    customer_id:fixture.ids.member,amount_cents:amount,data:withPass?{pass}: {}});
  try {
    must(await db.from("app_records").insert({id:pass,kind:"pass",title:"Synthetic pass",status:"active",customer_id:fixture.ids.member,data:{credits:5}}));
    must(await db.rpc("app_save_record",{p_actor:null,p_row:draft(0,"payment_due",2500)}));
    const charge=first(must(await db.rpc("app_begin_payment",{p_record:id,p_version:1,p_purpose:"class",p_amount:2500,p_period:null,p_target:"reserved"})) as Charge|Charge[]);
    const conversion=await db.rpc("app_save_record",{p_actor:null,p_row:draft(1,"reserved",0,true),p_credit:pass});
    assert.match(conversion.error?.message??"",/^PAYMENT:/);
    assert.deepEqual(must(await db.from("app_credit_uses").select("pass_id").eq("enrollment_id",id)),[]);
    must(await db.rpc("app_save_record",{p_actor:null,p_row:draft(1,"reserved",2500)}));
    must(await db.rpc("app_save_record",{p_actor:null,p_row:draft(2,"completed",2500)}));
    assert.equal(must(await db.rpc("app_apply_payment",{p_event_id:event,p_payment:charge.id,p_record:id,p_category:"paid",p_amount:2500,
      p_currency:"usd",p_checkout:"cs_"+id,p_intent:"pi_"+id,p_subscription:null})),"paid");
    const completed=first(must(await db.from("app_records").select("status,data").eq("id",id).single()));
    assert.equal(completed.status,"completed");assert.equal(completed.data.paid_cents,2500);
  } finally {
    must(await db.from("app_provider_events").delete().eq("id",event));
    must(await db.from("app_payments").delete().eq("record_id",id));
    must(await db.from("app_records").delete().in("id",[id,pass]));
  }
  console.log("✓ Checkout and credit writes stay consistent, and late paid events preserve attendance");
}

{
  const passId=randomUUID(), enrollmentId=randomUUID(), missingId=randomUUID(), wrongId=randomUUID();
  must(await db.from("app_records").insert({id:passId,kind:"pass",title:"Synthetic pack",status:"active",
    customer_id:fixture.ids.member,data:{credits:1}}));
  const save=(id:string,customer:string|null,credit:string|null)=>db.rpc("app_save_record",{
    p_actor:null,p_row:{id,kind:"enrollment",title:"Synthetic pack visit",status:"reserved",version:0,
      customer_id:customer,data:{pass:passId}},p_credit:credit,
  });
  try {
    assert.match((await save(missingId,null,null)).error?.message??"",/CREDIT:/);
    assert.match((await save(wrongId,fixture.ids.other,null)).error?.message??"",/CREDIT:/);
    must(await save(enrollmentId,fixture.ids.member,passId));
    assert.match((await db.from("app_records").update({customer_id:fixture.ids.other}).eq("id",passId)).error?.message??"",/^CREDIT:/);
    assert.match((await db.from("app_records").insert({id:missingId,kind:"enrollment",title:"Exhausted pass waitlist",
      status:"waitlisted",customer_id:fixture.ids.member,data:{pass:passId}})).error?.message??"",/^CREDIT:/);
    assert.deepEqual(must(await db.from("app_records").select("id").in("id",[missingId,wrongId])),[]);
    assert.equal((must(await db.from("app_credit_uses").select("enrollment_id").eq("pass_id",passId))??[]).length,1);
    console.log("✓ Enrollment and pass credit constraints remain atomic");
  } finally {
    must(await db.from("app_records").delete().in("id",[enrollmentId,missingId,wrongId]));
    must(await db.from("app_records").delete().eq("id",passId));
  }
}

{
  const customer=randomUUID(), enrollment=randomUUID(), pass=randomUUID(), revision="fixture:1", terms="Synthetic terms";
  const tokens=[randomUUID(),randomUUID()].map(value=>createHash("sha256").update(value).digest("hex"));
  const digest=createHash("sha256").update(terms).digest("hex");
  const expiry=new Date(Date.now()+600000).toISOString();
  try {
    must(await db.from("app_records").insert({id:customer,kind:"customer",title:"Synthetic contact",status:"active",data:{email:"old@example.test"}}));
    must(await db.from("app_records").insert([{id:enrollment,kind:"enrollment",title:"Synthetic visit",status:"reserved",customer_id:customer,
      data:{waiver_revision:revision,waiver_text:terms}},{id:pass,kind:"pass",title:"Synthetic pass",status:"active",customer_id:customer,data:{credits:2}}]));
    for(const [id,token] of [[enrollment,tokens[0]],[pass,tokens[1]]]) must(await db.rpc("app_issue_portal_link",{
      p_record:id,p_version:1,p_token_hash:token,p_expires:expiry,p_purpose:"record"}));
    must(await db.from("app_records").update({data:{email:"new@example.test"}}).eq("id",customer));
    const sign=await db.rpc("app_sign_studio_waiver",{p_enrollment:enrollment,p_customer:customer,p_version:1,p_revision:revision,
      p_name:"Synthetic name",p_digest:digest,p_portal_token_hash:tokens[0]});
    assert.match(sign.error?.message??"",/^STALE:/);
    const cancel=await db.rpc("app_save_portal_record",{p_record:enrollment,p_token_hash:tokens[0],p_row:{id:enrollment,kind:"enrollment",
      title:"Synthetic visit",status:"cancelled",version:1,customer_id:customer},p_resources:[],p_quantity:1,p_credit:null,p_event:{}});
    assert.match(cancel.error?.message??"",/^STALE:/);
    const pay=await db.rpc("app_begin_payment",{p_record:pass,p_version:1,p_purpose:"membership",p_amount:1000,p_period:"month",p_target:"active",p_portal_token_hash:tokens[1]});
    assert.match(pay.error?.message??"",/^STALE:/);
    const redemption=await db.rpc("app_create_intake",{p_key:randomUUID(),p_bucket:"fixture-revoked-pass",p_contact:{name:"Synthetic",email:"old@example.test"},
      p_row:{id:randomUUID(),kind:"enrollment",title:"Synthetic visit",status:"reserved",version:0,customer_id:customer,
        parent_id:fixture.ids.primary,data:{pass,session:fixture.ids.primary}},p_resources:[],p_quantity:1,p_credit:pass,
      p_token_hash:"unused-fixture",p_token_expires:expiry,p_pass_token_hash:tokens[1]});
    assert.match(redemption.error?.message??"",/^STALE:/);
    assert.deepEqual(must(await db.from("app_studio_waivers").select("enrollment_id").eq("enrollment_id",enrollment)),[]);
    const fresh=createHash("sha256").update(randomUUID()).digest("hex");
    must(await db.rpc("app_issue_portal_link",{p_record:enrollment,p_version:1,p_token_hash:fresh,p_expires:expiry,p_purpose:"record"}));
    must(await db.rpc("app_sign_studio_waiver",{p_enrollment:enrollment,p_customer:customer,p_version:1,p_revision:revision,
      p_name:"Synthetic name",p_digest:digest,p_portal_token_hash:fresh}));
    assert.equal(first(must(await db.from("app_studio_waivers").select("signed_name").eq("enrollment_id",enrollment).single())).signed_name,"Synthetic name");
  } finally {
    must(await db.from("app_studio_waivers").delete().eq("enrollment_id",enrollment));
    must(await db.from("app_records").delete().in("id",[enrollment,pass]));
    must(await db.from("app_records").delete().eq("id",customer));
  }
  console.log("✓ Guest mutations recheck the current grant inside their transaction");
}

{
  const classId=randomUUID(), firstId=randomUUID(), nextId=randomUUID();
  const shifted=(value:string)=>new Date(Date.parse(value)+86400000).toISOString();
  const slot=(version:number,starts_at:string,ends_at:string)=>({id:classId,kind:"session",title:"Synthetic movable class",
    status:"open",version,starts_at,ends_at,location_id:fixture.ids.site,data:{capacity:4}});
  const visit=(id:string)=>({id,kind:"enrollment",title:"Synthetic class registration",status:"reserved",version:0,
    customer_id:fixture.ids.member,parent_id:classId,location_id:fixture.ids.site,
    starts_at:fixture.unusedAt,ends_at:fixture.unusedEnd,data:{session:classId}});
  try {
    must(await db.rpc("app_save_record",{p_actor:null,p_row:slot(0,fixture.unusedAt,fixture.unusedEnd)}));
    must(await db.rpc("app_save_record",{p_actor:null,p_row:visit(firstId),p_resources:[classId]}));
    const [move,book]=await Promise.all([
      db.rpc("app_save_record",{p_actor:null,p_row:slot(1,shifted(fixture.unusedAt),shifted(fixture.unusedEnd))}),
      db.rpc("app_save_record",{p_actor:null,p_row:visit(nextId),p_resources:[classId]}),
    ]);
    assert.equal(move.error,null,move.error?.message);
    if (book.error) assert.match(book.error.message,/STALE:/);
    const seats=must(await db.from("app_allocations").select("starts_at,ends_at").eq("resource_id",classId))??[];
    assert.equal(seats.length,book.error?1:2);
    for (const seat of seats) {
      assert.equal(new Date(seat.starts_at).toISOString(),shifted(fixture.unusedAt));
      assert.equal(new Date(seat.ends_at).toISOString(),shifted(fixture.unusedEnd));
    }
    console.log("✓ Occupied class moves and concurrent reservations use one schedule");
  } finally {
    must(await db.from("app_messages").delete().in("record_id",[firstId,nextId]));
    must(await db.from("app_records").delete().in("id",[firstId,nextId]));
    must(await db.from("app_records").delete().eq("id",classId));
  }
}

const ownerId = (JSON.parse(readFileSync("artifacts/demo.json","utf8")) as {owner:string}).owner;
{
  const anchor=randomUUID(),classId=randomUUID(),requestId=randomUUID(),memberVisit=randomUUID();
  const source="a".repeat(64);
  const intake=(bucket:string,sourceBucket:string|null)=>db.rpc("app_create_intake",{
    p_key:requestId,p_bucket:bucket,p_contact:{name:"Synthetic guest",email:"request@example.test"},
    p_row:{id:randomUUID(),kind:"enrollment",title:"Synthetic booking",status:"reserved",version:0,parent_id:classId,
      location_id:fixture.ids.site,starts_at:fixture.unusedAt,ends_at:fixture.unusedEnd,data:{session:classId}},
    p_resources:[classId],p_quantity:1,p_credit:null,p_token_hash:"b".repeat(64),
    p_token_expires:new Date(Date.now()+1800000).toISOString(),p_source_bucket:sourceBucket,
  });
  try {
    must(await db.from("app_records").insert([{id:anchor,kind:"sale",title:"Rate history fixture",status:"open",data:{}},
      {id:classId,kind:"session",title:"Rate check class",status:"open",location_id:fixture.ids.site,
        starts_at:fixture.unusedAt,ends_at:fixture.unusedEnd,data:{capacity:4,public:true}}]));
    const samples=Array.from({length:300},(_,index)=>({id:randomUUID(),record_id:anchor,bucket:"sample:"+index,
      source_bucket:index<12?source:null,offer_id:index<150?classId:null}));
    must(await db.from("app_intake").insert(samples.slice(0,12)));
    assert.match((await intake("different-email",source)).error?.message??"",/RATE_LIMIT:/);
    must(await db.from("app_intake").insert(samples.slice(12,150)));
    assert.match((await intake("different-email",null)).error?.message??"",/RATE_LIMIT:/);
    must(await db.from("app_intake").update({offer_id:null}).eq("record_id",anchor));
    must(await db.from("app_intake").insert(samples.slice(150)));
    assert.match((await intake("different-email",null)).error?.message??"",/RATE_LIMIT:/);
    assert.deepEqual(must(await db.from("app_records").select("id").eq("parent_id",classId)),[]);
    must(await db.rpc("app_create_intake",{
      p_key:randomUUID(),p_bucket:"verified-member",p_contact:{name:"Synthetic member",email:fixture.guestEmail},
      p_row:{id:memberVisit,kind:"enrollment",title:"Member booking",status:"reserved",version:0,parent_id:classId,
        customer_id:fixture.ids.member,location_id:fixture.ids.site,starts_at:fixture.unusedAt,ends_at:fixture.unusedEnd,
        data:{session:classId,customer:fixture.ids.member}},
      p_resources:[classId],p_quantity:1,p_credit:null,p_token_hash:"c".repeat(64),
      p_token_expires:new Date(Date.now()+1800000).toISOString(),p_actor:auth.data.user!.id,
    }));
    assert.equal((must(await db.from("app_records").select("customer_id").eq("id",memberVisit).single()))?.customer_id,fixture.ids.member);
    console.log("✓ Independent public request budgets bound anonymous writes");
  } finally {
    must(await db.from("app_messages").delete().eq("record_id",memberVisit));
    must(await db.from("app_records").delete().eq("id",memberVisit));
    must(await db.from("app_records").delete().in("id",[anchor,classId]));
  }
}

const offlineId = randomUUID();
const invoice = first(must(await db.from("app_records").insert({kind:"invoice",title:"Synthetic offline payment test",
  status:"open",amount_cents:5000}).select("*").single()) as AppRecord|null);
const recordReceipt = (request:string,cents:number) => db.rpc("app_record_offline_payment",{
  p_actor:ownerId,p_record:invoice.id,p_key:request,p_amount:cents,p_tender:"check",p_note:"Synthetic check",
  p_received:"2026-11-27T20:00:00.000Z",p_purpose:"invoice",p_target:"paid",
});
try {
  const [one,two] = await Promise.all([recordReceipt(offlineId,1500),recordReceipt(offlineId,1500)]);
  assert.equal(one.error,null,one.error?.message);
  assert.equal(two.error,null,two.error?.message);
  const receipts = must(await db.from("app_payments").select("*").eq("record_id",invoice.id)) as Charge[];
  assert.equal(receipts.length,1,"A duplicate receipt key posts the same payment once.");
  assert.equal(receipts[0].tender,"check");
  const tooMuch = await recordReceipt(randomUUID(),3501);
  assert.match(tooMuch.error?.message ?? "",/remaining balance/);
  const changed = await db.rpc("app_reverse_offline_payment",{
    p_actor:ownerId,p_record:invoice.id,p_payment:offlineId,p_reason:"Duplicate check entry",
  });
  assert.equal(changed.error,null,changed.error?.message);
  const updated = first(must(await db.from("app_records").select("*").eq("id",invoice.id).single()) as AppRecord|null);
  assert.equal(updated.data.paid_cents,0);
  assert.equal(updated.status,"open");
  console.log("✓ Offline receipt retries, balance and reversal");
} finally {
  must(await db.from("app_payments").delete().eq("record_id",invoice.id));
  must(await db.from("app_records").delete().eq("id",invoice.id));
}
