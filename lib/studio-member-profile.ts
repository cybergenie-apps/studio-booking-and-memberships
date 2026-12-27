import { admin,must } from "./database";
import { canView,numberValue,type AppRecord,type Profile } from "./model";
import { assertOperator,assertReader,recordById } from "./records";
import { studioEnrollmentWaivers } from "./studio-waivers";
import { AppError } from "./validation";

type WaiverHistoryRow = {enrollment_id:string;session_id:string|null;revision:string;signed_at:string;signed_name:string;member_verified:boolean};

export async function studioMemberProfile(profile:Profile,id:string) {
  assertOperator(profile);
  const db=admin();
  const member=await recordById(db,id);
  assertReader(profile,member);
  if(member.kind!=="customer") throw new AppError("Choose a member.");
  let scope=db.from("app_records").select("*").eq("customer_id",id).in("kind",["enrollment","pass","sale"]);
  const location=profile.role==="staff" ? profile.location_id : null;
  if(location) scope=scope.eq("location_id",location);
  const rows=(must(await scope.order("starts_at",{ascending:false,nullsFirst:false}).limit(500)) as AppRecord[])
    .filter(row=>canView(profile,row));
  const enrollmentIds=rows.filter(row=>row.kind==="enrollment").map(row=>row.id);
  const passes=rows.filter(row=>row.kind==="pass");
  const [signed,history,uses,payments]=await Promise.all([
    studioEnrollmentWaivers(db,enrollmentIds),
    db.rpc("app_studio_waiver_history",{p_customer:id,p_ids:location?enrollmentIds:null,p_location:location})
      .select("enrollment_id,session_id,revision,signed_name,signed_at,member_verified").then(must),
    passes.length?db.from("app_credit_uses").select("pass_id,cycle").in("pass_id",passes.map(row=>row.id)).then(must):[],
    ["owner","manager"].includes(profile.role) && rows.length
      ?db.from("app_payments").select("record_id,status,amount,refunded,tender,paid_at").in("record_id",rows.map(row=>row.id))
        .in("status",["paid","refunded"]).order("paid_at",{ascending:false}).limit(150).then(must):null,
  ]);
  const now=Date.now();
  const visits=rows.filter(row=>row.kind==="enrollment").map(row=>({
    id:row.id,title:row.title,starts:row.starts_at,status:row.status,
    upcoming:!!row.starts_at && Date.parse(row.starts_at)>=now && ["payment_due","reserved","waitlisted"].includes(row.status),
    waiver:signed.get(row.id)?.signed_at ?? (row.data.waiver_revision?"outstanding":null),
  }));
  const waiverHistory=(history as WaiverHistoryRow[]).map(row=>({
    id:[row.enrollment_id,row.session_id,row.revision,row.member_verified].join(":"),
    revision:row.revision,signedAt:row.signed_at,signedBy:row.signed_name,memberVerified:row.member_verified,
  }));
  return {visits,waiverHistory,passes:passes.map(row=>({
    id:row.id,title:row.title,status:row.status,expires:row.data.expires_on,
    remaining:row.data.unlimited ? null:Math.max(0,numberValue(row.data.credits)-
      (uses??[]).filter(use=>use.pass_id===row.id && use.cycle===numberValue(row.data.credit_cycle)).length),
  })),payments};
}

export type MemberProfile=Awaited<ReturnType<typeof studioMemberProfile>>;
