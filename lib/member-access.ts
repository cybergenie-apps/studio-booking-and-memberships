import { admin } from "./database";
import { issuePortalLink,newToken } from "./intake";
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
  await issuePortalLink(db,row,token,new Date(Date.now()+20*60000).toISOString(),"member");
  return {url:"/portal/"+token};
}
