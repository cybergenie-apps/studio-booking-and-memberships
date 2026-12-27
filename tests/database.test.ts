import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { loadEnvFile } from "node:process";
import { createClient } from "@supabase/supabase-js";
import { admin, first, integrationsMode, must, publicConfig } from "../lib/database";
import { definition } from "../lib/definition";
import type { AppRecord, Charge, Profile } from "../lib/model";
import { studioMemberProfile } from "../lib/studio-member-profile";

loadEnvFile(".env.local");
assert.equal(integrationsMode(),"demo","Tests require a loopback database with synthetic data.");
const fixture = JSON.parse(readFileSync("artifacts/demo.json","utf8")) as {
  ids:Record<string,string>;owner:string;staff:string;ownerEmail:string;guestEmail:string;scopedEmail:string;password:string;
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
  const renewalId = "evt_renewal_" + passId;
  const failedId = "evt_failed_" + passId;
  must(await db.from("app_records").insert([{id:passId,kind:"pass",title:"Synthetic membership cycle",status:"active",
    customer_id:fixture.ids.member,data:{credits:5}},
    {id:bookingId,kind:"enrollment",title:"Synthetic previous-cycle visit",status:"checked_in",customer_id:fixture.ids.member,data:{}}]));
  const charge = first(must(await db.from("app_payments").insert({record_id:passId,purpose:"membership",amount:5000,
    currency:"usd",status:"paid",period:"month",provider_subscription:"sub_cycle_fixture"}).select("*").single()) as Charge|null);
  try {
    must(await db.from("app_credit_uses").insert({pass_id:passId,enrollment_id:bookingId,cycle:0}));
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
    assert.equal(must(await db.rpc("app_apply_payment",{...next,p_event_id:failedId,p_category:"renewal_failed",p_occurred_at:20})),"overdue");
    const failed = first(must(await db.from("app_records").select("*").eq("id",passId).single()) as AppRecord|null);
    assert.equal(failed.status,"overdue");
  } finally {
    must(await db.from("app_provider_events").delete().in("id",[renewalId,failedId]));
    must(await db.from("app_credit_uses").delete().eq("pass_id",passId));
    must(await db.from("app_payments").delete().eq("record_id",passId));
    must(await db.from("app_records").delete().in("id",[bookingId,passId]));
  }
  console.log("✓ Recurring membership renewal resets credits and failed billing marks the pass overdue");
}

const ownerId = (JSON.parse(readFileSync("artifacts/demo.json","utf8")) as {owner:string}).owner;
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

{
  const visit = {id:randomUUID(),kind:"enrollment",title:"Synthetic waiver visit",status:"reserved",
    customer_id:fixture.ids.member,parent_id:fixture.ids.offer,data:{waiver_revision:"database-check-in-test",waiver_text:"Fictional terms."}};
  const unsignedId = randomUUID();
  const noWaiverId = randomUUID();
  const waiverRequest = {p_enrollment:visit.id,p_revision:visit.data.waiver_revision,p_name:"Synthetic Member",
    p_digest:"a".repeat(64),p_version:1,p_member:null};
  try {
    const unsigned = await db.from("app_records").insert({...visit,id:unsignedId,status:"checked_in"});
    assert.match(unsigned.error?.message ?? "",/^WAIVER:/,"An unsigned visit cannot be created as checked in.");
    must(await db.from("app_records").insert(visit));
    must(await db.rpc("app_sign_studio_waiver",waiverRequest));
    const reassigned = await db.from("app_records")
      .update({customer_id:fixture.ids.other,status:"checked_in"}).eq("id",visit.id);
    assert.match(reassigned.error?.message ?? "",/^WAIVER:/,"The previous attendee's signature does not cover the new attendee.");
    const moved = await db.from("app_records")
      .update({parent_id:fixture.ids.primary,status:"checked_in"}).eq("id",visit.id);
    assert.match(moved.error?.message ?? "",/^WAIVER:/,"A guest signature remains with the class it covered.");
    const signedIn = auth.data.user!.id;
    must(await db.rpc("app_sign_studio_waiver",{...waiverRequest,p_member:signedIn}));
    must(await db.from("app_records").insert({...visit,id:unsignedId,parent_id:fixture.ids.primary}));
    const reuse = {...waiverRequest,p_enrollment:unsignedId,p_name:null,p_digest:null};
    const guestReuse = await db.rpc("app_sign_studio_waiver",reuse);
    assert.match(guestReuse.error?.message ?? "",/^WAIVER:/,"An ordinary guest cannot reuse a member signature.");
    must(await db.rpc("app_sign_studio_waiver",{...reuse,p_member:signedIn}));
    must(await db.from("app_records").update({status:"checked_in"}).eq("id",unsignedId));
    must(await db.from("app_records").update({status:"checked_in"}).eq("id",visit.id));
    must(await db.from("app_records").insert({...visit,id:noWaiverId,status:"checked_in",data:{}}));
    console.log("✓ Check-in requires a waiver for the final visit and attendee when the class requires one");
  } finally {
    must(await db.from("app_studio_waivers").delete().eq("enrollment_id",visit.id));
    must(await db.from("app_records").delete().in("id",[visit.id,unsignedId,noWaiverId]));
  }
}

{
  const visitId = randomUUID();
  const remoteClassId = randomUUID();
  const memberId = randomUUID();
  const getProfile = async (id:string) => first(must(await db.from("app_profiles").select("*").eq("id",id).single()) as Profile|null);
  const sign = (revision:string,version:number) => db.rpc("app_sign_studio_waiver",{
    p_enrollment:visitId,p_revision:revision,p_name:"Synthetic Member",p_digest:"b".repeat(64),p_version:version,p_member:null,
  });
  const visitHistory = async (profile:Profile) =>
    (await studioMemberProfile(profile,memberId)).waiverHistory
      .filter(row=>row.id.startsWith(visitId+":")).map(row=>row.revision).sort();
  try {
    must(await db.from("app_records").insert({id:memberId,kind:"customer",title:"Synthetic history member",
      status:"active",location_id:fixture.ids.site}));
    must(await db.from("app_records").insert({id:remoteClassId,kind:"session",title:"Synthetic remote class",status:"published",
      location_id:fixture.ids.remote}));
    must(await db.from("app_records").insert({id:visitId,kind:"enrollment",title:"Synthetic moved visit",status:"reserved",
      parent_id:remoteClassId,location_id:fixture.ids.remote,customer_id:memberId,
      data:{waiver_revision:"remote-terms",waiver_text:"Synthetic remote terms."}}));
    must(await sign("remote-terms",1));
    must(await db.from("app_records").update({parent_id:fixture.ids.primary,location_id:fixture.ids.site,version:2,
      data:{waiver_revision:"local-terms",waiver_text:"Synthetic local terms."}}).eq("id",visitId));
    must(await sign("local-terms",2));
    assert.deepEqual(await visitHistory(await getProfile(fixture.staff)),["local-terms"],
      "Location-scoped staff should see only signatures from classes at their location.");
    assert.deepEqual(await visitHistory(await getProfile(fixture.owner)),["local-terms","remote-terms"],
      "The owner keeps the original visit history.");
    console.log("✓ Waiver history keeps the source class location after a visit moves");
  } finally {
    must(await db.from("app_studio_waivers").delete().eq("enrollment_id",visitId));
    must(await db.from("app_records").delete().eq("id",visitId));
    must(await db.from("app_records").delete().in("id",[remoteClassId,memberId]));
  }
}
