import { admin,must } from "./database";
import { queueMessage } from "./messages";
import type { AppRecord } from "./model";
import { numberValue } from "./model";
import { prepareRecord,recordById,writePrepared } from "./records";
import { AppError } from "./validation";

export async function promoteStudioWaitlist() {
  const db=admin();
  const waiting=must(await db.from("app_records").select("*").eq("kind","enrollment").eq("status","waitlisted")
    .gt("starts_at",new Date().toISOString()).order("created_at").order("id").limit(120)) as AppRecord[];
  let promoted=0;
  for (const row of waiting) {
    if (!row.parent_id || !row.customer_id) continue;
    const session=await recordById(db,row.parent_id);
    if (session.status!=="open" || session.data.auto_waitlist!==true) continue;
    try {
      const next=row.data.pass || row.amount_cents===0 ? "reserved":"payment_due";
      const draft=await prepareRecord(db,{kind:row.kind,title:row.title,version:row.version,status:next},row);
      draft.row.data.auto_offer=true;
      const saved=await writePrepared(db,draft,undefined,{origin:"waitlist_auto"});
      await studioOfferMessage(saved);
      promoted++;
    } catch(error) {
      if (!(error instanceof AppError && ["CAPACITY","CREDIT","STALE","SCHEDULE"].includes(error.code))) throw error;
    }
  }
  return promoted;
}

async function studioOfferMessage(row:AppRecord) {
  if (!row.customer_id) return;
  const contact=await recordById(admin(),row.customer_id);
  if (!contact.data.email) return;
  await queueMessage(row,{channel:"email",subject:"A studio place opened",
    body:row.status==="reserved"?"Your spot is now reserved.":"A spot is held for you. Open your booking to pay before it expires.",
    link:true,dedup:"studio-waitlist:"+row.id+":"+row.version});
}

export async function sendStudioSessionUpdate(row:AppRecord,previous:AppRecord|undefined) {
  if (row.kind!=="session" || !previous ||
      (previous.starts_at===row.starts_at && previous.ends_at===row.ends_at && row.status!=="cancelled")) return;
  const db=admin();
  const children=must(await db.from("app_records").select("*").eq("kind","enrollment").eq("parent_id",row.id).limit(250)) as AppRecord[];
  const affected=children.filter(item=>!!item.customer_id &&
    (row.status==="cancelled"?item.data.cancelled_by_studio===row.version:["reserved","payment_due","waitlisted"].includes(item.status)));
  for (const item of affected) {
    const contact=await recordById(db,item.customer_id!);
    if (!contact.data.email) continue;
    await queueMessage(item,{channel:"email",subject:row.title+(row.status==="cancelled"?" was canceled":" has a new schedule"),
      body:row.status==="cancelled"?"The studio canceled this occurrence. Check your account or contact the studio for help.":
        "The studio updated this occurrence. Open your booking for its new time.",
      link:true,dedup:"studio-session:"+row.id+":"+row.version+":"+item.id});
  }
}

export function studioMemberTotals(rows:AppRecord[],customer:string) {
  return {visits:rows.filter(row=>row.kind==="enrollment" && row.customer_id===customer &&
    ["checked_in","completed"].includes(row.status)).length,
    paid:rows.filter(row=>row.customer_id===customer).reduce((sum,row)=>sum+numberValue(row.data.paid_cents),0)};
}
