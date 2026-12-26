import { admin,must } from "./database";
import { newToken,tokenHash } from "./intake";
import type { Profile } from "./model";
import { assertReader,recordById } from "./records";
import { AppError } from "./validation";

export async function memberLink(profile:Profile,id:string) {
  const db=admin();
  const row=await recordById(db,id);
  assertReader(profile,row);
  if (profile.role!=="customer" || !profile.customer_id || profile.customer_id!==row.customer_id ||
    !["enrollment","pass"].includes(row.kind)) throw new AppError("This member record is unavailable.",404);
  if (row.kind==="enrollment" && row.data.waiver_revision && row.data.waiver_member!==profile.customer_id) {
    must(await db.from("app_records").update({data:{...row.data,waiver_member:profile.customer_id},
      version:row.version+1,updated_at:new Date().toISOString()})
      .eq("id",row.id).eq("customer_id",profile.customer_id).eq("version",row.version));
  }
  const token=newToken();
  must(await db.from("app_portal_links").insert({token_hash:tokenHash(token),record_id:row.id,
    expires_at:new Date(Date.now()+20*60000).toISOString()}));
  return {url:"/portal/"+token};
}
