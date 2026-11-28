import { createHash } from "node:crypto";
import { z } from "zod";
import { admin,must } from "./database";
import type { AppRecord,Profile } from "./model";
import { assertOperator,prepareRecord,writePrepared } from "./records";
import { studioCsvRows,studios } from "./studio-import-format";
import { AppError,moneyCents,parse } from "./validation";

function importId(value:string) {
  const hex=createHash("sha256").update(value).digest("hex");
  return hex.slice(0,8)+"-"+hex.slice(8,12)+"-4"+hex.slice(13,16)+"-a"+hex.slice(17,20)+"-"+hex.slice(20,32);
}

export async function importStudioMembers(input:unknown,profile:Profile) {
  assertOperator(profile);
  const body=parse(z.object({vendor:z.enum(studios),csv:z.string().min(1).max(120000),preview:z.boolean()}),input);
  const scope=profile.role==="staff" ? profile.location_id:null;
  const db=admin();
  const parsed=studioCsvRows(body.vendor,body.csv);
  const output=[];
  for (const row of parsed) {
    const item={row:row.row,title:row.name || row.email,status:"",detail:row.issue};
    if (row.issue) {output.push({...item,status:"error"});continue;}
    const query=db.from("app_records").select("*").eq("kind","customer").eq("data->>email",row.email).limit(3);
    if (scope) query.eq("location_id",scope);
    const matches=must(await query) as AppRecord[];
    if (matches.length>1) {output.push({...item,status:"error",detail:"Multiple contacts use this email. Resolve them first."});continue;}
    const memberId=matches[0]?.id ?? importId("studio-member:"+String(scope??"all")+":"+row.email);
    const packKey=row.pack?importId("studio-csv-pack:"+memberId+":"+row.pack.toLowerCase()):"";
    const existingPack=packKey ? must(await db.from("app_records").select("id").eq("id",packKey).maybeSingle()):null;
    const planId=row.pack&&row.price?importId("studio-plan:"+body.vendor+":"+String(scope??"all")+":"+row.pack.toLowerCase()):"";
    const planRecord=planId?must(await db.from("app_records").select("amount_cents,data").eq("id",planId).maybeSingle()):null;
    if(planRecord&&(planRecord.amount_cents!==moneyCents(row.price)||planRecord.data.period!==row.planPeriod)) {
      output.push({...item,status:"error",detail:"This pricing option already exists with different terms."});continue;
    }
    if (matches.length && (!packKey || existingPack) && (!planId || planRecord)) {output.push({...item,status:"already imported"});continue;}
    try {
      const member= !matches.length ? await prepareRecord(db,{kind:"customer",id:memberId,title:row.name,data:{
        email:row.email,phone:row.phone,location:scope,import_source:body.vendor,csv_waiver_reported:row.waiver,
      }},undefined,profile):null;
      if(planId && !planRecord) {
        const plan=await prepareRecord(db,{id:planId,kind:"plan",title:row.pack,status:"active",
          data:{location:scope,amount:row.price,period:row.planPeriod,credits:row.balance,public:false}},undefined,profile);
        if(!body.preview)await writePrepared(db,plan,profile,{origin:"studio_csv",source:body.vendor});
      }
      if (member && !body.preview) await writePrepared(db,member,profile,{origin:"studio_csv",source:body.vendor});
      if (packKey && !existingPack && !body.preview) {
        const pack=await prepareRecord(db,{kind:"pass",id:packKey,title:row.pack,status:"active",data:{
          customer:memberId,location:scope,plan:planId||undefined,period:"once",credits:row.balance,expires_on:row.expiry,notes:"Imported from "+body.vendor,
        }},undefined,profile);
        await writePrepared(db,pack,profile,{origin:"studio_csv",source:body.vendor});
      }
      output.push({...item,status:body.preview?"ready":"imported",
        detail:(row.pack ? row.pack+" · "+row.balance+" credits. ":"")+(row.waiver?"Imported waiver flag. Confirm the original evidence separately.":"")});
    } catch(error) {
      output.push({...item,status:"error",detail:error instanceof AppError?error.message:"Check the member data."});
    }
  }
  return output;
}
