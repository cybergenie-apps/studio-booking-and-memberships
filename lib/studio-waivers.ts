import { createHash } from "node:crypto";
import { must,type AdminClient } from "./database";
import type { AppRecord } from "./model";
import { stringValue } from "./model";
import { AppError } from "./validation";

export async function studioWaiver(db:AdminClient,row:AppRecord) {
  if (row.kind!=="enrollment" || !row.customer_id || !row.data.waiver_revision) return null;
  return must(await db.from("app_studio_waivers").select("signed_name,signed_at")
    .eq("customer_id",row.customer_id).eq("revision",stringValue(row.data.waiver_revision)).maybeSingle()) as
    {signed_name:string;signed_at:string} | null;
}

export async function acceptStudioWaiver(db:AdminClient,row:AppRecord,name:string) {
  const terms = stringValue(row.data.waiver_text);
  if (!row.customer_id || !terms || !row.data.waiver_revision) throw new AppError("A signed waiver is unavailable.",409);
  must(await db.rpc("app_sign_studio_waiver",{
    p_enrollment:row.id,p_revision:stringValue(row.data.waiver_revision),p_name:name,
    p_digest:createHash("sha256").update(terms).digest("hex"),
  }));
}
