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
  const token=newToken();
  must(await db.from("app_portal_links").insert({token_hash:tokenHash(token),record_id:row.id,
    expires_at:new Date(Date.now()+20*60000).toISOString()}));
  return {url:"/portal/"+token};
}
