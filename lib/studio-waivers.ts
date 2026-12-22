import { createHash } from "node:crypto";
import { must,type AdminClient } from "./database";
import type { AppRecord,Profile } from "./model";
import { stringValue } from "./model";
import { AppError } from "./validation";

type Signature={enrollment_id:string;signed_enrollment_id:string;revision:string;signed_name:string;signed_at:string};
export async function studioEnrollmentWaivers(db:AdminClient,ids:string[]) {
  const batches=Array.from({length:Math.ceil(ids.length/200)},(_,index)=>ids.slice(index*200,(index+1)*200));
  const signatures=await Promise.all(batches.map(async batch=>
    must(await db.rpc("app_studio_waivers_for_enrollments",{p_ids:batch})) as Signature[]));
  return new Map(signatures.flat().map(row=>[row.enrollment_id,row]));
}

export function isLinkedMember(profile:Profile|null|undefined,row:AppRecord) {
  return profile?.role==="customer" && !!profile.customer_id && profile.customer_id===row.customer_id;
}

export async function studioWaiver(db:AdminClient,row:AppRecord,profile?:Profile|null) {
  if (row.kind!=="enrollment" || !row.customer_id || !row.data.waiver_revision) return null;
  let query=db.from("app_studio_waivers").select("signed_name,signed_at,verified_member")
    .eq("customer_id",row.customer_id).eq("revision",stringValue(row.data.waiver_revision));
  if (isLinkedMember(profile,row) && row.data.member_association_verified===true) {
    query=query.or("enrollment_id.eq."+row.id+",verified_member.eq.true");
  } else query=query.eq("enrollment_id",row.id);
  return must(await query.order("verified_member",{ascending:false}).order("signed_at").limit(1).maybeSingle()) as
    {signed_name:string;signed_at:string;verified_member:boolean} | null;
}

export async function acceptStudioWaiver(db:AdminClient,row:AppRecord,name:string,profile?:Profile|null) {
  const terms = stringValue(row.data.waiver_text);
  if (!row.customer_id || !terms || !row.data.waiver_revision) throw new AppError("A signed waiver is unavailable.",409);
  must(await db.rpc("app_sign_studio_waiver",{
    p_enrollment:row.id,p_customer:row.customer_id,p_version:row.version,
    p_revision:stringValue(row.data.waiver_revision),p_name:name,p_actor:isLinkedMember(profile,row)?profile!.id:null,
    p_digest:createHash("sha256").update(terms).digest("hex"),
  }));
}
