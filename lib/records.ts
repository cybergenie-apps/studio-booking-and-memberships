import { randomUUID } from "node:crypto";
import { studioEnrollmentWaivers } from "./studio-waivers";
import { definition as appDefinition } from "./definition";
import { admin, first, must, type AdminClient } from "./database";
import type { AppDefinition, AppRecord, Entity, FieldValue, Profile, RecordData, RecordDraft } from "./model";
import { allowedStates, canView, closedStates, isOperator, numberValue, stringValue, valueArray } from "./model";
import { AppError, assertZone, fieldToDraft, normalizeDraft, parse, totalAmount, uuid } from "./validation";
import { prepareSmsContact } from "./sms-consent";

export const definition: AppDefinition = appDefinition;
const entities = new Map(definition.entities.map((entity) => [entity.key, entity]));
export const defaultZone = process.env.APP_TIMEZONE ?? "America/Los_Angeles";

export function entityFor(kind: string): Entity {
  const entity = entities.get(kind);
  if (!entity) throw new AppError("This record type is not supported.",404,"NOT_FOUND");
  return entity;
}

export async function recordById(db: AdminClient, id: string) {
  parse(uuid,id);
  return first(must(await db.from("app_records").select("*").eq("id",id).maybeSingle()) as AppRecord | null);
}

export function assertReader(profile: Profile, record: AppRecord) {
  if (!canView(profile,record) && !(profile.role === "staff" && profile.location_id === record.id && record.kind === "location")) {
    throw new AppError("This record could not be found.",404,"NOT_FOUND");
  }
}

export function assertOperator(profile: Profile) {
  if (!isOperator(profile)) throw new AppError("This action requires a staff account.",403,"ACCESS");
}

export function assertManager(profile: Profile) {
  if (profile.role !== "owner" && profile.role !== "manager") throw new AppError("This action requires a manager.",403,"ACCESS");
}

export const vendorFields = new Set(["starts_at","ends_at","resolution"]);
export const vendorStatuses = new Set(["scheduled","in_progress","completed"]);

type Prepared = {
  row: Omit<AppRecord,"created_at"|"updated_at">;
  resources: string[];
  quantity: number;
  credit: string | null;
};

function referenceId(value: unknown) {
  return typeof value === "string" && value ? parse(uuid,value) : null;
}

async function referenceRecords(db: AdminClient, entity: Entity, data: RecordData) {
  const linked = entity.fields.flatMap((field) => {
    if (!field.target) return [];
    const ids = field.type === "references" ? valueArray(data[field.key]) : [referenceId(data[field.key])].filter((id):id is string => !!id);
    return ids.map((id) => ({id,kind:field.target!}));
  });
  const ids = [...new Set(linked.map((link) => link.id))];
  if (!ids.length) return new Map<string, AppRecord>();
  const rows = must(await db.from("app_records").select("*").in("id",ids)) as AppRecord[];
  const byId = new Map(rows.map((row) => [row.id,row]));
  if (linked.some(({id,kind}) => byId.get(id)?.kind !== kind)) {
    throw new AppError("A selected item is missing or is the wrong type.");
  }
  return byId;
}

async function timezoneFor(db: AdminClient, entity: Entity, draft: RecordDraft, previous?: AppRecord) {
  const location = referenceId(draft.data?.location ?? previous?.data.location);
  if (location) {
    const row = await recordById(db,location);
    if (row.kind !== "location") throw new AppError("Select a valid location.");
    return assertZone(stringValue(row.data.timezone) || defaultZone);
  }
  const reserve = entity.reserve;
  const occurrence = reserve?.occurrence && referenceId(draft.data?.[reserve.occurrence] ?? previous?.data[reserve.occurrence]);
  if (occurrence) {
    const row = await recordById(db,occurrence);
    return assertZone(stringValue(row.data.timezone) || defaultZone);
  }
  return assertZone(stringValue(previous?.data.timezone) || defaultZone);
}

function validScheduledTime(start: string | null, end: string | null) {
  if (!start || !end || Date.parse(end) <= Date.parse(start)) {
    throw new AppError("Enter a start and an end time in the correct order.");
  }
}

async function tourPrice(db: AdminClient, data: RecordData, departure: AppRecord, refs: Map<string,AppRecord>) {
  const activityId = stringValue(departure.data.activity);
  const tier = refs.get(stringValue(data.tier));
  const addons = valueArray(data.addons).map((id) => refs.get(id)!);
  if ([tier,...addons].some((item) => item && (item.status !== "active" || item.data.activity !== activityId))) {
    throw new AppError("Select ticket tiers and add-ons for this activity.");
  }
  const perPerson = tier ? numberValue(tier.data.amount) : numberValue(departure.data.amount);
  const qty = numberValue(data.quantity);
  const subtotal = perPerson * qty + addons.reduce((sum,item) => sum + numberValue(item.data.amount),0);
  const code = stringValue(data.coupon).trim().toUpperCase();
  if (code) {
    const candidates = must(await db.from("app_records").select("*").eq("kind","coupon")
      .eq("status","active").eq("data->>code",code).limit(20)) as AppRecord[];
    const today = new Date().toISOString().slice(0,10);
    const coupon = candidates.find((item) => (!item.data.activity || item.data.activity === activityId) &&
      (!item.data.expires_on || stringValue(item.data.expires_on) >= today));
    if (!coupon) throw new AppError("This coupon is unavailable for the departure.");
    data.discount = Math.round(subtotal * numberValue(coupon.data.percent) / 100) + numberValue(coupon.data.amount);
  }
  data.tax_percent = numberValue(departure.data.tax_percent);
  data.fees = numberValue(departure.data.fees);
  return totalAmount(data,subtotal);
}

function selectedResources(data: RecordData, key?: string) {
  if (!key) return [];
  const single = data[key];
  return typeof single === "string" ? [single] : valueArray(single);
}

export async function prepareRecord(
  db: AdminClient,
  draft: RecordDraft,
  previous?: AppRecord,
  profile?: Profile,
): Promise<Prepared> {
  const entity = entityFor(draft.kind);
  if (profile && previous) assertReader(profile,previous);
  const status = draft.status ?? previous?.status ?? entity.states[0];
  if (!entity.states.includes(status) || (previous && !allowedStates(entity,previous.status).includes(status))) {
    throw new AppError("This status change is not available.",409,"STATUS");
  }
  if (profile) {
    if (profile.role==="instructor") {
      if (!previous || previous.kind!=="enrollment" || previous.assignee_id!==profile.id || status!=="checked_in" ||
        Object.keys(draft.data??{}).length>0 || draft.title!==previous.title) {
        throw new AppError("Use an assigned roster to check in an attendee.",403,"ACCESS");
      }
    } else if (profile.role === "vendor") {
      if (!previous || previous.kind !== "ticket" || !vendorStatuses.has(status) ||
        Object.keys(draft.data ?? {}).some((key) => !vendorFields.has(key)) || draft.title !== previous.title) {
        throw new AppError("Vendors can update scheduling and completion on assigned work orders.",403,"ACCESS");
      }
    } else assertOperator(profile);
    if (entity.key === "ticket" && previous?.status !== status && status === "approved") assertManager(profile);
  }
  if (profile && previous?.kind === "pass" && previous.status !== status && ["active","paused","ended"].includes(status)) {
    const subscription = must(await db.from("app_payments").select("id").eq("record_id",previous.id)
      .not("provider_subscription","is",null).eq("status","paid").limit(1));
    if (subscription?.length) throw new AppError("Use the subscription controls for a Stripe-managed membership.",409,"PAYMENT");
  }
  const input: RecordDraft = { ...draft, data: { ...draft.data } };
  const profileLocation = profile?.role === "staff" && profile.location_id;
  if (profileLocation && !previous && entity.fields.some((field) => field.key === "location") && !input.data?.location) {
    input.data = {...input.data, location:profileLocation};
  }
  const zone = await timezoneFor(db,entity,input,previous);
  const data = normalizeDraft(entity,input,zone,previous);
  if (entity.key === "customer") prepareSmsContact(data,input,previous,profile);
  if (entity.key === "coupon" && data.code) data.code = stringValue(data.code).trim().toUpperCase();
  if (entity.key==="schedule_rule" && stringValue(data.blackouts).split(/\s+/).filter(Boolean)
    .some(day => !/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(Date.parse(day)) ||
      new Date(day+"T00:00:00Z").toISOString().slice(0,10)!==day)) {
    throw new AppError("Enter blackout dates as YYYY-MM-DD.");
  }
  const references = await referenceRecords(db,entity,data);
  const previousRefIds = new Set(Object.values(previous?.data ?? {}).flatMap((value) =>
    typeof value === "string" ? [value] : valueArray(value)));
  for (const link of references.values()) {
    if (link.status === "archived" && !previousRefIds.has(link.id)) throw new AppError("A selected item is archived.");
    if (profileLocation && link.location_id && link.location_id !== profileLocation) {
      throw new AppError("Choose records at your assigned location.",403,"ACCESS");
    }
  }

  const reserve = entity.reserve;
  const occurrence = reserve?.occurrence ? references.get(stringValue(data[reserve.occurrence])) : undefined;
  const parentId = entity.parent ? referenceId(data[entity.parent]) : null;
  const parent = parentId ? references.get(parentId) : undefined;
  const location = occurrence?.location_id ?? referenceId(data.location) ?? parent?.location_id ??
    (profileLocation || null);
  const customer = referenceId(data.customer) ?? parent?.customer_id ?? (entity.key === "customer" ? null : previous?.customer_id ?? null);
  if (profileLocation && location !== profileLocation && previous?.id !== profileLocation) {
    throw new AppError("Choose your assigned location.",403,"ACCESS");
  }
  if (location && entity.fields.some((field) => field.key === "location")) {
    data.location = location;
    if (zone === defaultZone && occurrence?.data.timezone) data.timezone = occurrence.data.timezone;
  }
  if (customer && entity.fields.some((field) => field.key === "customer")) data.customer = customer;
  if (entity.key==="enrollment" && data.pass && ["payment_due","reserved","waitlisted","checked_in","completed"].includes(status)) {
    const pass=references.get(stringValue(data.pass));
    if (!customer || pass?.customer_id!==customer) throw new AppError("Select the member who owns this pass.",409,"CREDIT");
    if (status==="payment_due") throw new AppError("Reserve the spot using the selected pass.",409,"CREDIT");
    data.amount=0;
  }

  const instructor=entity.key==="session"?references.get(stringValue(data.instructor)):undefined;
  const assignee = (entity.key==="session"?instructor?.assignee_id:occurrence?.assignee_id) ?? referenceId(data.assignee);
  if (assignee) {
    const assigneeProfile = must(await db.from("app_profiles").select("id,role,active,location_id").eq("id",assignee).maybeSingle()) as Profile | null;
    if (!assigneeProfile?.active || assigneeProfile.role === "customer" ||
      (assigneeProfile.location_id && location && assigneeProfile.location_id !== location)) {
      throw new AppError("Select an active team member who can access this location.");
    }
  }

  if (entity.key === "ticket" && status === "approved" && previous?.status !== "approved") {
    data.approved_at = new Date().toISOString();
    data.approved_by = profile?.name ?? "Operator";
    data.approved_amount_cents = numberValue(data.estimate);
  }
  if (entity.key === "ticket" && ["scheduled","in_progress","completed","closed"].includes(status) &&
    numberValue(data.estimate) > 0 && numberValue(data.approved_amount_cents) < numberValue(data.estimate)) {
    throw new AppError("Approve the estimate before scheduling or completing this work.",409,"APPROVAL");
  }
  if (previous?.status !== status && ["closed","completed","complete"].includes(status)) data.completed_at = new Date().toISOString();

  if (entity.key==="enrollment" && profile && isOperator(profile) && (!previous || previous.customer_id!==customer)) {
    data.member_association_verified=!!customer;
  }
  if (entity.key==="enrollment" && occurrence && (!previous || previous.parent_id!==occurrence.id)) {
    data.cancel_hours = numberValue(occurrence.data.cancel_hours);
    data.keep_late_credit = occurrence.data.keep_late_credit===true;
    delete data.waiver_revision;
    delete data.waiver_text;
    const id = stringValue(occurrence.data.waiver);
    if (id) {
      const waiver = await recordById(db,id);
      if (waiver.kind==="waiver" && waiver.status==="active") {
        data.waiver_revision = waiver.id+":"+waiver.version;
        data.waiver_text = stringValue(waiver.data.body);
      }
    }
  }
  const start = occurrence?.starts_at ?? (stringValue(data.starts_at) || null);
  const end = occurrence?.ends_at ?? (stringValue(data.ends_at) || null);
  if (end) validScheduledTime(start,end);
  const reserves = !!reserve?.states.includes(status);
  const requestedResources = [
    ...selectedResources(data,reserve?.resources),
    ...selectedResources(data,reserve?.resource),
    ...selectedResources(occurrence?.data ?? {},reserve?.inheritResources),
    ...(occurrence ? [occurrence.id] : []),
  ];
  const resources = reserves ? [...new Set(requestedResources)] : [];
  const qty = reserve?.quantity ? numberValue(data[reserve.quantity]) : 1;
  if (reserves || ["departure","session"].includes(entity.key) && status === "open" ||
    entity.key === "ticket" && status === "scheduled") validScheduledTime(start,end);
  if (reserves && entity.key === "event" && !resources.length) {
    throw new AppError("Choose at least one venue space to hold this date.");
  }
  if (reserves && entity.key === "job" && !resources.length && !assignee) {
    throw new AppError("Choose a technician or team member to schedule this job.");
  }
  if (reserves && occurrence && occurrence.status !== "open" &&
    (!previous || previous.parent_id !== occurrence.id || closedStates.has(previous.status) || previous.status === "waitlisted")) {
    throw new AppError("This session or departure is closed to new bookings.");
  }
  if (reserves && occurrence && (!previous || previous.status === "waitlisted") && start && Date.parse(start) <= Date.now()) {
    throw new AppError("Choose a future time.");
  }
  if (entity.key === "event" && resources.length) {
    const guests = numberValue(data.guests);
    const roomLimit = resources.reduce((sum,id) => sum + numberValue(references.get(id)?.data.guest_capacity),0);
    if (roomLimit && guests > roomLimit) throw new AppError("The selected spaces do not fit this group.");
  }
  if (entity.key === "session" && data.room &&
    numberValue(references.get(stringValue(data.room))?.data.guest_capacity) < numberValue(data.capacity)) {
    throw new AppError("The session capacity exceeds the room limit.");
  }
  if (entity.key === "reservation" && status === "checked_in" && data.waiver_required && !data.waiver_signed) {
    throw new AppError("A signed waiver is required before check-in.",409,"WAIVER");
  }

  let amount = totalAmount(data);
  if (entity.key === "reservation" && occurrence && numberValue(data.amount) === 0) {
    const changedTerms = !previous || ["quantity","departure","tier","addons","coupon"].some((key) =>
      JSON.stringify(previous.data[key]) !== JSON.stringify(data[key]));
    amount = changedTerms ? await tourPrice(db,data,occurrence,references) : previous!.amount_cents;
  }
  if (entity.key === "enrollment" && occurrence && !data.pass && numberValue(data.amount) === 0) amount = occurrence.amount_cents;
  if (numberValue(data.deposit) > amount) throw new AppError("The deposit cannot exceed the total.");

  if (previous?.data.signed_name &&
    ["amount","line_items","tax_percent","fees","discount","deposit","contract","notes","starts_at","ends_at","guests","spaces","menus","package"]
      .some((key) => JSON.stringify(data[key]) !== JSON.stringify(previous.data[key]))) {
    throw new AppError("The terms of an accepted proposal are locked. Create a revised copy for new terms.",409,"SIGNATURE");
  }
  if (previous && amount !== previous.amount_cents) {
    const charge = must(await db.from("app_payments").select("id").eq("record_id",previous.id)
      .in("status",["open","paid","issue"]).limit(1)) as {id:string}[];
    if (charge.length) throw new AppError("Resolve the existing payment before changing this total.",409,"PAYMENT");
  }
  const holding = !!reserve?.holding?.includes(status);
  const holdUntil = holding ? (previous?.hold_until ?? new Date(Date.now() + (reserve?.minutes ?? 30) * 60000).toISOString()) : null;

  return {
    row: {
      id: previous?.id ?? draft.id ?? randomUUID(),kind:entity.key,title:draft.title,status,data,
      customer_id:customer,location_id:location,parent_id:parentId,assignee_id:assignee,
      starts_at:start,ends_at:end,hold_until:holdUntil,amount_cents:amount,version:draft.version ?? (previous?.version ?? 0),
    },
    resources,quantity:qty,credit:entity.key === "enrollment" && reserves && data.pass
      ? referenceId(data.pass) : null,
  };
}

export async function writePrepared(db: AdminClient, prepared: Prepared, profile?: Profile, event: RecordData = {},
  portal?:{record:string;hash:string}) {
  const args={p_row:prepared.row,p_resources:prepared.resources,p_quantity:prepared.quantity,p_credit:prepared.credit,p_event:event};
  const saved=portal?await db.rpc("app_save_portal_record",{...args,p_record:portal.record,p_token_hash:portal.hash}):
    await db.rpc("app_save_record",{...args,p_actor:profile?.id??null});
  return first(must(saved) as AppRecord | AppRecord[]);
}

export async function saveRecord(draft: RecordDraft, profile: Profile) {
  const db = admin();
  const previous = draft.id ? await recordById(db,draft.id) : undefined;
  if (previous) assertReader(profile,previous);
  if (previous && previous.kind !== draft.kind) throw new AppError("This record type cannot change.");
  if (previous && draft.version === undefined) throw new AppError("Refresh this record before changing it.",409,"STALE");
  const prepared = await prepareRecord(db,draft,previous,profile);
  return writePrepared(db,prepared,profile);
}

export async function listWorkspace(profile: Profile) {
  const db = admin();
  let query = db.from("app_records").select("*").order("created_at",{ascending:false}).limit(1000);
  if (profile.role==="instructor") query=query.in("kind",["session","enrollment"]).eq("assignee_id",profile.id);
  if (profile.role === "vendor") query = query.eq("assignee_id",profile.id);
  if (profile.role === "customer") {
    if (!profile.customer_id) return [];
    query = query.or("customer_id.eq." + profile.customer_id + ",id.eq." + profile.customer_id);
  }
  if (profile.role === "staff" && profile.location_id) {
    query = query.or("location_id.eq." + profile.location_id + ",id.eq." + profile.location_id);
  }
  const rows = must(await query) as AppRecord[];
  if (profile.role==="customer") {
    const passIds=rows.filter(row=>row.kind==="pass" && !row.data.unlimited).map(row=>row.id);
    const uses=passIds.length
      ? must(await db.from("app_credit_uses").select("pass_id,cycle").in("pass_id",passIds)) as {pass_id:string;cycle:number}[] : [];
    for (const row of rows) if (row.kind==="pass" && !row.data.unlimited) {
      const consumed=uses.filter(use=>use.pass_id===row.id && use.cycle===numberValue(row.data.credit_cycle)).length;
      row.data.remaining_credits=Math.max(0,numberValue(row.data.credits)-consumed);
    }
  }
  if(isOperator(profile)||profile.role==="instructor") {
    const enrollments=rows.filter(row=>row.kind==="enrollment");
    const contacts=[...new Set(enrollments.flatMap(row=>row.customer_id?[row.customer_id]:[]))];
    const [people,signatures]=await Promise.all([
      contacts.length?db.from("app_records").select("id,title").eq("kind","customer").in("id",contacts).limit(1000).then(must):[],
      studioEnrollmentWaivers(db,enrollments.map(row=>row.id)),
    ]);
    const names=new Map((people??[]).map(row=>[row.id,row.title]));
    for(const row of enrollments) {
      row.data.attendee_name=names.get(row.customer_id??"")??null;
      row.data.attendee_waiver=signatures.has(row.id)?"signed":row.data.waiver_revision?"required":null;
    }
  }
  return rows.map((row) => visibleRecord(profile,row));
}

export function visibleRecord(profile: Profile,row:AppRecord):AppRecord {
  if (isOperator(profile)) return row;
  if (profile.role==="instructor") {
    const fields=new Set(["type","level","capacity","starts_at","ends_at","session","timezone","notes","attendee_name","attendee_waiver"]);
    return {...row,amount_cents:0,customer_id:null,data:Object.fromEntries(Object.entries(row.data).filter(([key])=>fields.has(key)))};
  }
  const fields = profile.role === "vendor" ? new Set([
    ...entityFor(row.kind).expose ?? [],"entry_notes","availability","resolution","timezone",
  ]) : new Set([...entityFor(row.kind).expose ?? [],"payment_status","paid_cents","remaining_credits","timezone"]);
  if (row.kind === "customer") fields.add("email");
  return {...row, data:Object.fromEntries(Object.entries(row.data).filter(([key]) => fields.has(key)))};
}

export function draftFor(entity: Entity, kind: string, data: Record<string, FieldValue>, title: string): RecordDraft {
  return {kind,title,data:Object.fromEntries(
    entity.fields.filter((field) => data[field.key] !== undefined)
      .map((field) => [field.key,fieldToDraft(field,data[field.key])]),
  )};
}

export function copiedValue(target: Entity, destination: string, value: FieldValue): FieldValue | unknown {
  const field = target.fields.find((candidate) => candidate.key === destination);
  return field ? fieldToDraft(field,field.type === "references" && typeof value === "string" ? [value] : value) : value;
}
