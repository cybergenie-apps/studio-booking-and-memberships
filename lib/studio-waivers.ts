import { createHash } from "node:crypto";
import { must,type AdminClient } from "./database";
import type { AppRecord } from "./model";
import { stringValue } from "./model";
import { AppError } from "./validation";

type Signature={enrollment_id:string;signed_enrollment_id:string;revision:string;signed_name:string;signed_at:string};
export async function studioEnrollmentWaivers(db:AdminClient,ids:string[]) {
  const batches=Array.from({length:Math.ceil(ids.length/200)},(_,index)=>ids.slice(index*200,(index+1)*200));
  const signatures=await Promise.all(batches.map(async batch=>
    must(await db.rpc("app_studio_waivers_for_enrollments",{p_ids:batch})) as Signature[]));
  return new Map(signatures.flat().map(row=>[row.enrollment_id,row]));
}

export function hasAppliedMemberWaiver(row:AppRecord) {
  const claim = row.data.waiver_member;
  return Array.isArray(claim) && claim.length===3 && claim[0]===row.customer_id &&
    claim[1]===row.parent_id && claim[2]===row.data.waiver_revision;
}

export async function studioWaiver(db:AdminClient,row:AppRecord,allowReuse:boolean) {
  if (row.kind!=="enrollment" || !row.customer_id || !row.data.waiver_revision) return null;
  return must(await db.rpc("app_studio_waiver_for_visit",{
    p_customer:row.customer_id,p_revision:stringValue(row.data.waiver_revision),p_enrollment:row.id,
    p_session:row.parent_id,p_reuse:allowReuse,
  }).select("signed_name,member_verified").maybeSingle()) as {signed_name:string;member_verified:boolean} | null;
}

export async function acceptStudioWaiver(db:AdminClient,row:AppRecord,name:string|null,actorId:string|null) {
  const terms = stringValue(row.data.waiver_text);
  if (!row.customer_id || !terms || !row.data.waiver_revision) throw new AppError("A signed waiver is unavailable.",409);
  must(await db.rpc("app_sign_studio_waiver",{
    p_enrollment:row.id,p_revision:stringValue(row.data.waiver_revision),p_name:name,
    p_digest:name===null ? null : createHash("sha256").update(terms).digest("hex"),p_version:row.version,p_member:actorId,
  }));
}
