import { createHash } from "node:crypto";
import { z } from "zod";
import { admin,must } from "./database";
import type { AppRecord,Profile } from "./model";
import { assertOperator,prepareRecord,writePrepared } from "./records";
import { studioCsvRows,studioImportFormats,studios } from "./studio-import-format";
import { AppError,moneyCents,parse } from "./validation";

function importId(value:string) {
  const hex=createHash("sha256").update(value).digest("hex");
  return hex.slice(0,8)+"-"+hex.slice(8,12)+"-4"+hex.slice(13,16)+"-a"+hex.slice(17,20)+"-"+hex.slice(20,32);
}

export async function importStudioMembers(input:unknown,profile:Profile) {
  assertOperator(profile);
  const body=parse(z.object({vendor:z.enum(studios),format:z.enum(studioImportFormats).default("auto"),
    csv:z.string().min(1).max(120000),preview:z.boolean()}),input);
  const scope=profile.role==="staff"?profile.location_id:null;
  const db=admin();
  const parsed=studioCsvRows(body.vendor,body.csv,body.format);
  const output=[];
  for (const row of parsed) {
    const item={row:row.row,title:row.kind==="pricing"?row.pack:row.name||row.email,detail:row.issue};
    if (row.issue) {output.push({...item,status:"error"});continue;}
    try {
      const planId=row.pack?importId("studio-plan:"+body.vendor+":"+String(scope??"all")+":"+row.pack.toLowerCase()):"";
      const plan=planId?must(await db.from("app_records").select("*").eq("id",planId).maybeSingle()) as AppRecord|null:null;
      if(plan&&row.price&&(plan.amount_cents!==moneyCents(row.price)||plan.data.period!==row.planPeriod||
        (row.kind==="pricing"&&(plan.data.credits!==row.planCredits||plan.data.unlimited!==row.unlimited||plan.data.duration!==row.days)))) {
        throw new AppError("This pricing option already exists with different terms. Review the saved plan first.");
      }
      const savePlan=async ()=>{
        if(!planId||!row.price||plan)return false;
        const draft=await prepareRecord(db,{id:planId,kind:"plan",title:row.pack,status:"active",
          data:{location:scope,amount:row.price,period:row.planPeriod,credits:row.planCredits,unlimited:row.unlimited,duration:row.days,public:false}},
          undefined,profile);
        if(!body.preview)await writePrepared(db,draft,profile,{origin:"studio_csv",source:body.vendor,report:row.kind});
        return true;
      };
      if(row.kind==="pricing") {
        const change=await savePlan();
        output.push({...item,status:change?(body.preview?"ready":"imported"):"already imported",
          detail:"USD "+row.price+" · "+row.planPeriod+" · "+(row.unlimited?"unlimited":row.planCredits+" class credits")});
        continue;
      }

      const query=db.from("app_records").select("*").eq("kind","customer").eq("data->>email",row.email).limit(3);
      if(scope)query.eq("location_id",scope);
      const matches=must(await query) as AppRecord[];
      if(matches.length>1)throw new AppError("Multiple contacts use this email. Resolve them first.");
      const member=matches[0];
      const memberId=member?.id??importId("studio-member:"+String(scope??"all")+":"+row.email);
      const packId=row.pack?importId("studio-csv-pack:"+memberId+":"+row.pack.toLowerCase()):"";
      const pack=packId?must(await db.from("app_records").select("id").eq("id",packId).maybeSingle()):null;
      const recordEvidence=row.waiver&&member?.data.csv_waiver_reported!==true;
      const createPlan=await savePlan();
      if(member&&(!packId||pack)&&!recordEvidence&&!createPlan) {
        output.push({...item,status:"already imported"});continue;
      }
      if(!body.preview) {
        if(!member||recordEvidence) {
          const draft=await prepareRecord(db,{kind:"customer",id:memberId,title:member?.title??row.name,version:member?.version,
            data:member?{csv_waiver_reported:true}:{email:row.email,phone:row.phone,location:scope,
              import_source:body.vendor,csv_waiver_reported:row.waiver}},member,profile);
          await writePrepared(db,draft,profile,{origin:"studio_csv",source:body.vendor,report:"members"});
        }
        if(packId&&!pack) {
          const draft=await prepareRecord(db,{kind:"pass",id:packId,title:row.pack,status:"active",
            data:{customer:memberId,location:scope,plan:plan||createPlan?planId:undefined,
              period:"once",credits:row.balance,expires_on:row.expiry,notes:"Imported from "+body.vendor}},
            undefined,profile);
          await writePrepared(db,draft,profile,{origin:"studio_csv",source:body.vendor,report:"members"});
        }
      }
      output.push({...item,status:body.preview?"ready":"imported",
        detail:[row.pack?row.pack+" · "+row.balance+" credits.":"",row.waiver?"Imported waiver reference. Confirm original evidence separately.":""].filter(Boolean).join(" ")});
    } catch(error) {
      output.push({...item,status:"error",detail:error instanceof AppError?error.message:"Check the studio data."});
    }
  }
  return output;
}
