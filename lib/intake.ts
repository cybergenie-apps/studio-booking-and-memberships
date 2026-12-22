import { acceptStudioWaiver,studioWaiver } from "./studio-waivers";
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { isIP } from "node:net";
import type { Intake, AppRecord, FieldValue, Profile, PublicOffer, PortalView, RecordData } from "./model";
import { isLinkedMember,labelFor, numberValue, stringValue } from "./model";
import { admin, first, must, type AdminClient } from "./database";
import { assertOperator, assertReader, copiedValue, definition, entityFor, prepareRecord, recordById, writePrepared } from "./records";
import { AppError, e164, type IntakeInput } from "./validation";
import { allowedPayments,isBillingPayer } from "./payment-rules";

export const tokenHash = (token: string) => createHash("sha256").update(token).digest("hex");
export const newToken = () => randomBytes(32).toString("base64url");

function linkSecret() {
  const secret = process.env.APP_LINK_SECRET;
  if (!secret || secret.length < 32) throw new AppError("Configure APP_LINK_SECRET with at least 32 random characters.",503,"CONFIG");
  return secret;
}

export function intakeSourceBucket(request:Request) {
  if (process.env.VERCEL!=="1") return null;
  const ip=request.headers.get("x-vercel-forwarded-for")?.trim();
  return ip && isIP(ip) ? createHmac("sha256",linkSecret()).update("intake-source:"+ip).digest("hex") : null;
}

export function modeFor(key: string) {
  const mode = definition.intake.find((item) => item.key === key);
  if (!mode) throw new AppError("This form is not available.",404,"NOT_FOUND");
  return mode;
}

function publicRow(row: AppRecord, mode: Intake) {
  return row.kind === mode.catalog && ["open","active"].includes(row.status) && row.data.public === true &&
    (!mode.futureOnly || !!row.starts_at && Date.parse(row.starts_at) > Date.now());
}

export async function publicCatalog() {
  const db = admin();
  const catalog: Record<string,PublicOffer[]> = {};
  for (const mode of definition.intake) {
    if (!mode.catalog) continue;
    let query = db.from("app_records").select("*").eq("kind",mode.catalog).eq("data->>public","true")
      .in("status",["open","active"]).order("starts_at",{ascending:true,nullsFirst:false}).limit(250);
    if (mode.futureOnly) query = query.gt("starts_at",new Date().toISOString());
    const rows = must(await query) as AppRecord[];
    const inventory=mode.catalog==="session" && rows.length
      ? must(await db.rpc("app_studio_availability",{p_sessions:rows.map(row=>row.id)})) as {id:string;available:number}[]:[];
    const available=new Map(inventory.map(row=>[row.id,row.available]));
    const relatedIds=[...new Set(rows.flatMap(row=>[row.location_id,stringValue(row.data.instructor)].filter(Boolean)))];
    const related=mode.catalog==="session" && relatedIds.length
      ? must(await db.from("app_records").select("id,title,kind").in("id",relatedIds).in("kind",["location","instructor"])):[];
    const names=new Map((related??[]).map(row=>[row.id,row.title]));
    catalog[mode.key] = rows.map((row) => ({
      id:row.id,title:row.title,starts_at:row.starts_at,ends_at:row.ends_at,description:stringValue(row.data.description) || null,
      amount_cents:row.amount_cents,available:available.get(row.id),
      detail:{...Object.fromEntries(
        [...mode.catalogFields ?? [],"activity","timezone"].filter((key) => row.data[key] !== undefined).map((key) => [key,row.data[key]]),
      ),location_name:names.get(row.location_id)||null,instructor_name:names.get(stringValue(row.data.instructor))||null},
    }));
  }
  const options: {id:string; kind:string; activity:string; title:string; amount:number}[] = [];
  if (definition.slug === "tour-booking") {
    const rows = must(await db.from("app_records").select("*").in("kind",["ticket_tier","addon"])
      .eq("status","active").eq("data->>public","true").limit(400)) as AppRecord[];
    options.push(...rows.map((row) => ({
      id:row.id,kind:row.kind,title:row.title,activity:stringValue(row.data.activity),amount:row.amount_cents,
    })));
  }
  return {catalog,options};
}

export async function portalRecord(db: AdminClient, token: string) {
  if (!/^[A-Za-z0-9_-]{32,128}$/.test(token)) throw new AppError("This link is missing or expired.",404,"NOT_FOUND");
  const result=must(await db.rpc("app_portal_record",{p_token_hash:tokenHash(token)})) as AppRecord|AppRecord[]|null;
  const row=Array.isArray(result)?result[0]:result;
  if (!row?.id) throw new AppError("This link is missing or expired. Ask the business for a new link.",404,"NOT_FOUND");
  return row;
}

export async function issuePortalLink(db:AdminClient,row:AppRecord,token:string,expires:string,purpose:"record"|"member"|"notice") {
  must(await db.rpc("app_issue_portal_link",{p_record:row.id,p_version:row.version,p_token_hash:tokenHash(token),
    p_expires:expires,p_purpose:purpose}));
}

export async function createPortalLink(profile: Profile, id: string) {
  assertOperator(profile);
  const db = admin();
  const row = await recordById(db,id);
  assertReader(profile,row);
  if (entityFor(row.kind).section !== "operations") throw new AppError("Choose a workflow record to share.");
  const token = newToken();
  const expires = new Date(Date.now() + 30*86400000).toISOString();
  await issuePortalLink(db,row,token,expires,"record");
  return {url:"/portal/" + token,expires};
}

function inputValue(value: unknown): FieldValue {
  if (typeof value === "number" || typeof value === "string" || typeof value === "boolean" || Array.isArray(value)) return value as FieldValue;
  return null;
}

export async function submitIntake(input: IntakeInput,profile?:Profile|null,sourceBucket?:string|null) {
  const db = admin();
  const mode = modeFor(input.mode);
  const member=profile?.role==="customer" && profile.customer_id ? profile : null;
  const fingerprint=createHmac("sha256",linkSecret()).update(member?"member:"+member.id+":"+input.email:"guest:"+input.email).digest("hex");
  const token=createHmac("sha256",linkSecret()).update([
    input.requestId,fingerprint,mode.pass && input.passToken?tokenHash(input.passToken):"",
  ].join(":")).digest("base64url");
  const resultFor=(row:AppRecord)=>({portal:"/portal/"+token,status:row.status,id:row.id});
  const prior=must(await db.from("app_intake").select("record_id").eq("id",input.requestId).eq("bucket",fingerprint).maybeSingle());
  if (prior) {
    const row=await portalRecord(db,token);
    if (row.id!==prior.record_id) throw new AppError("This request link is no longer available.",409,"STALE");
    return resultFor(row);
  }
  const entity = entityFor(mode.kind);
  const data = Object.fromEntries(Object.entries(input.data).filter(([key]) => mode.fields.includes(key)));
  const offer = input.offer ? await recordById(db,input.offer) : null;
  if (mode.catalog && (!offer || !publicRow(offer,mode))) {
    throw new AppError("Choose an available option from this list.",409,"OFFER");
  }
  if (offer && mode.catalogRef) data[mode.catalogRef] = offer.id;
  if (offer) {
    for (const [destination,source] of Object.entries(mode.copy ?? {})) {
      const value = offer.data[source];
      if (value !== undefined) data[destination] = copiedValue(entity,destination,value);
    }
  }

  if (mode.key === "package" && offer && Number(inputValue(data.guests)) > numberValue(offer.data.guest_capacity)) {
    throw new AppError("This package cannot fit that party size. Send an event inquiry instead.");
  }
  if (mode.kind === "reservation" && offer) {
    const activity = await recordById(db,stringValue(offer.data.activity));
    if (activity.status !== "active") throw new AppError("This activity is no longer available.",409);
    if (activity.data.waiver) {
      const waiver = await recordById(db,stringValue(activity.data.waiver));
      if (waiver.kind === "waiver" && waiver.status === "active") {
        data.waiver_text = waiver.data.body;
        data.waiver_required = waiver.data.required === true;
      }
    }
    if (activity.data.terms) data.guest_notes = [data.guest_notes, activity.data.terms].filter(Boolean).join("\n\n");
    const optionIds = [data.tier,...(Array.isArray(data.addons) ? data.addons : [])]
      .filter((item): item is string => typeof item === "string" && item.length > 0);
    for (const id of optionIds) {
      const item = await recordById(db,id);
      if (item.status !== "active" || item.data.public !== true || item.data.activity !== activity.id) {
        throw new AppError("A selected ticket or add-on is unavailable.");
      }
    }
  }
  if (mode.kind === "pass" && offer?.data.period === "once") {
    data.expires_on = new Date(Date.now() + numberValue(offer.data.duration) * 86400000).toISOString().slice(0,10);
  }
  if (mode.kind === "ticket" && offer?.location_id) {
    const property = await recordById(db,offer.location_id);
    if (data.priority === "Emergency" && (property.data.emergency_notes || property.data.after_hours_phone)) {
      data.public_update = stringValue(property.data.emergency_notes) + (property.data.after_hours_phone
        ? " Call " + stringValue(property.data.after_hours_phone) + "." : "");
    }
    if (!stringValue(data.description)) throw new AppError("Describe the maintenance issue.");
  }

  let status = mode.status;
  if (member) {
    const contact=await recordById(db,member.customer_id!);
    if (contact.kind!=="customer" || contact.status!=="active" ||
      stringValue(contact.data.email).toLowerCase()!==input.email) {
      throw new AppError("Use the email on your linked member account.",403,"ACCESS");
    }
    data.customer=contact.id;
  }
  if (mode.pass && input.passToken) {
    const pass = await portalRecord(db,input.passToken);
    if (pass.kind !== "pass" || pass.status !== "active" || !pass.customer_id) throw new AppError("This pass is not active.");
    const linked = await recordById(db,pass.customer_id);
    if (stringValue(linked.data.email).toLowerCase() !== input.email ||
      member && member.customer_id!==pass.customer_id) {
      throw new AppError("Use the email on the pass.",403);
    }
    data.pass = pass.id;
    data.customer = pass.customer_id;
    data.amount = "0";
  }
  if (mode.kind === "enrollment" && offer && !data.pass && offer.amount_cents > 0) status = "payment_due";
  if (mode.kind === "pass" && offer?.amount_cents === 0) status = "active";
  const rawTitle = input.title || (offer ? (mode.title ?? entity.label) + " · " + offer.title : entity.label + " from " + input.name);
  const title = rawTitle.slice(0,180);
  const phone = input.phone ? e164(input.phone) : "";
  if (input.phone && !phone) throw new AppError("Enter a valid phone number with country code.");
  if (input.smsConsent && !phone) throw new AppError("Enter a mobile number to receive text updates.");
  const smsRequest = input.smsConsent ? {sms_requested_phone:phone,sms_requested_at:new Date().toISOString()} : {};
  const run = async (nextStatus: string) => {
    const prepared = await prepareRecord(db,{id:randomUUID(),kind:mode.kind,title,status:nextStatus,data});
    Object.assign(prepared.row.data,smsRequest);
    return first(must(await db.rpc("app_create_intake",{
      p_key:input.requestId,p_bucket:fingerprint,p_contact:{name:input.name,email:input.email,phone,sms_consent:false,
        sms_consent_review_required:input.smsConsent,...smsRequest},
      p_row:prepared.row,p_resources:prepared.resources,p_quantity:prepared.quantity,p_credit:prepared.credit,
      p_token_hash:tokenHash(token),p_token_expires:new Date(Date.now()+30*86400000).toISOString(),
      p_actor:member?.id??null,p_source_bucket:sourceBucket??null,
      p_pass_token_hash:mode.pass && input.passToken?tokenHash(input.passToken):null,
    })) as AppRecord | AppRecord[]);
  };
  let row: AppRecord;
  try {
    row = await run(status);
  } catch (error) {
    if (mode.waitlist && input.waitlist && error instanceof AppError && error.code === "CAPACITY") {
      row = await run("waitlisted");
    } else throw error;
  }
  return resultFor(row);
}

export async function portalView(db: AdminClient, row: AppRecord, profile?:Profile|null): Promise<PortalView> {
  const entity = entityFor(row.kind);
  const expired = row.hold_until && Date.parse(row.hold_until) <= Date.now();
  const data: RecordData = {};
  for (const key of entity.expose ?? []) {
    let value = row.data[key];
    const field = entity.fields.find((item) => item.key === key);
    if (field?.type === "reference" && typeof value === "string") {
      const record = await recordById(db,value).catch(() => null);
      value = record?.title ?? null;
    }
    if (field?.type === "references" && Array.isArray(value)) {
      const titles = await Promise.all(value.filter((id):id is string => typeof id === "string")
        .map((id) => recordById(db,id).then((link) => link.title).catch(() => "")));
      value = titles.filter(Boolean);
    }
    data[key] = value ?? null;
  }
  data.timezone = row.data.timezone ?? null;
  data.payment_status = row.data.payment_status ?? null;
  const linkedMember=isLinkedMember(profile,row);
  const signedWaiver = await studioWaiver(db,row,profile);
  if (row.kind==="enrollment" && row.data.waiver_text) {
    data.waiver_text=row.data.waiver_text;
    data.waiver_name=signedWaiver?.signed_name ?? null;
    data.waiver_scope=linkedMember?"member":"visit";
  }
  let canManageBilling=false;
  if (row.kind==="pass" && linkedMember && !expired && ["active","overdue","paused"].includes(row.status)) {
    const charge=must(await db.from("app_payments").select("payer_profile_id,payer_customer_id,provider_customer")
      .eq("record_id",row.id).not("provider_subscription","is",null).eq("status","paid")
      .order("created_at",{ascending:false}).limit(1).maybeSingle());
    canManageBilling=!!charge && isBillingPayer(row,charge,profile);
  }
  return {
    id:row.id,kind:row.kind,title:row.title,status:expired ? "expired" : row.status,amount_cents:row.amount_cents,
    paid_cents:numberValue(row.data.paid_cents),hold_until:row.hold_until,starts_at:row.starts_at,ends_at:row.ends_at,data,
    signature:stringValue(row.data.signed_name) || undefined,
    canAccept:!expired && entity.guestAccept?.from === row.status &&
      (!row.data.valid_until || stringValue(row.data.valid_until) >= new Date().toISOString().slice(0,10)),
    canCancel:!expired && !!entity.guestCancel?.includes(row.status),
    canMessage:["reservation","ticket","event","inquiry","request","enrollment"].includes(row.kind) &&
      !["cancelled","refunded","closed","completed","expired"].includes(row.status),
    canWaive:row.kind==="enrollment" && ["payment_due","reserved","waitlisted"].includes(row.status) &&
      !!row.data.waiver_text && (!signedWaiver || linkedMember &&
        (!signedWaiver.verified_member || row.data.member_association_verified!==true)) && !expired,
    canManageBilling,
    payments:expired ? [] : allowedPayments(entity,row).map(({purpose,label,amount}) => ({purpose,label,amount})),
  };
}

export async function portalAction(token: string, command: "accept"|"cancel"|"waiver"|"message", text: string,profile?:Profile|null) {
  const db = admin();
  const row = await portalRecord(db,token);
  const entity = entityFor(row.kind);
  const view = await portalView(db,row,profile);
  const portal={record:row.id,hash:tokenHash(token)};
  if (command === "message" && view.canMessage && text.trim()) {
    if (row.kind === "reservation") {
      const prepared = await prepareRecord(db,{kind:"change_request",title:"Guest change · " + row.title.slice(0,150),
        data:{reservation:row.id,customer:row.customer_id,location:row.location_id,details:text}});
      await writePrepared(db,prepared,undefined,{origin:"guest"},portal);
    } else {
      must(await db.rpc("app_add_guest_message",{p_token_hash:tokenHash(token),p_text:text}));
    }
    return {message:"Your message was shared."};
  }
  if (command === "accept" && view.canAccept && text.trim()) {
    const prepared = await prepareRecord(db,{kind:row.kind,title:row.title,
      status:entity.guestAccept!.to,version:row.version},row);
    prepared.row.data.signed_name = text;
    prepared.row.data.signed_at = new Date().toISOString();
    await writePrepared(db,prepared,undefined,{origin:"guest",signature:text},portal);
    return {message:labelFor(entity.guestAccept!.to) + "."};
  }
  if (command === "waiver" && view.canWaive && text.trim()) {
    await acceptStudioWaiver(db,row,text,portal.hash,profile);
    return {message:"Waiver recorded."};
  }
  if (command === "cancel" && view.canCancel) {
    const status = entity.states.includes("cancelled") ? "cancelled" : "archived";
    const prepared = await prepareRecord(db,{kind:row.kind,title:row.title,status,version:row.version},row);
    await writePrepared(db,prepared,undefined,{origin:"guest",note:text},portal);
    return {message:"Cancellation recorded. Any refund will be handled by the business."};
  }
  throw new AppError("This action is no longer available.",409,"STATUS");
}
