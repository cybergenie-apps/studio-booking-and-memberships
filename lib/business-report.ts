import { admin,must } from "./database";
import { numberValue,stringValue,type AppRecord,type Profile } from "./model";
import { assertOperator,defaultZone } from "./records";
import { z } from "zod";
import { AppError,parse,toInstant,uuid } from "./validation";

type Row={id:string;title:string;group:string;date:string;status:string;count:number|null;capacity:number|null;value:number;cash:number};
type Metrics={label:string;value:number;money?:boolean}[];
const kinds=["session","enrollment","pass","sale"];
const paymentReport=true;
export async function businessReport(profile:Profile,query:URLSearchParams) {
  assertOperator(profile);
  const params=parse(z.object({from:z.iso.date(),through:z.iso.date(),location:uuid.or(z.literal("")).default(""),
    detail:z.string().max(180).default(""),sessionType:z.enum(["","Class","Appointment","Workshop"]).default("")}),Object.fromEntries(query));
  if(params.through<params.from || Date.parse(params.through)-Date.parse(params.from)>366*86400000)
    throw new AppError("Choose a range of up to 367 calendar days.");
  const date=new Intl.DateTimeFormat("sv-SE",{timeZone:defaultZone,dateStyle:"short"});
  const from=toInstant(params.from+"T00:00",defaultZone);
  const end=new Date(Date.parse(params.through+"T00:00:00Z")+86400000).toISOString().slice(0,10);
  const through=toInstant(end+"T00:00",defaultZone);
  const scope=profile.role==="staff" && profile.location_id ? profile.location_id : params.location;
  const db=admin();
  let select=db.from("app_records").select("*").in("kind",kinds)
    .or("and(starts_at.gte."+from+",starts_at.lt."+through+"),and(created_at.gte."+from+",created_at.lt."+through+"),and(updated_at.gte."+from+",updated_at.lt."+through+")")
    .limit(1000);
  if(scope) select=select.eq("location_id",scope);
  const records=must(await select) as AppRecord[];
  const ids=[...new Set(records.flatMap(row=>[row.parent_id,row.assignee_id,stringValue(row.data.activity),stringValue(row.data.instructor)].filter((id):id is string=>!!id)))];
  const [settings]=await Promise.all([
    ids.length?db.from("app_records").select("id,title,kind,data").in("kind",["activity","instructor","departure","session"]).in("id",ids).then(must):[],
    ids.length?db.from("app_profiles").select("id,name").in("id",ids).then(must):[],
  ]);
  const recordIndex=new Map(records.map(row=>[row.id,row]));
  const settingsIndex=new Map((settings??[]).map(row=>[row.id,row]));
  const balances=new Map<string,number>();
  const inside=(stamp:string|null)=>!!stamp && Date.parse(stamp)>=Date.parse(from) && Date.parse(stamp)<Date.parse(through);
  const reportCash=paymentReport && ["owner","manager"].includes(profile.role);
  if(reportCash) {
    const paymentRows=must(await db.from("app_payments").select("record_id,amount,refunded").in("status",["paid","refunded"])
      .gte("paid_at",from).lt("paid_at",through).limit(1000))??[];
    const additionalIds=[...new Set(paymentRows.map(row=>row.record_id).filter(id=>!recordIndex.has(id)))];
    for(let index=0;index<additionalIds.length;index+=125){
      let query=db.from("app_records").select("*").in("id",additionalIds.slice(index,index+125)).in("kind",kinds);
      if(scope) query=query.eq("location_id",scope);
      for(const row of (must(await query)??[]) as AppRecord[]) recordIndex.set(row.id,row);
    }
    for(const row of paymentRows) if(recordIndex.has(row.record_id)) balances.set(row.record_id,(balances.get(row.record_id)??0)+row.amount-row.refunded);
  }
  if(params.sessionType) {
    const missing=[...new Set([...recordIndex.values()].flatMap(row=>row.kind==="enrollment"&&row.parent_id
      &&!recordIndex.has(row.parent_id)&&!settingsIndex.has(row.parent_id)?[row.parent_id]:[]))];
    for(let index=0;index<missing.length;index+=125) {
      let query=db.from("app_records").select("id,title,kind,data").eq("kind","session").in("id",missing.slice(index,index+125));
      if(scope)query=query.eq("location_id",scope);
      for(const row of must(await query)??[])settingsIndex.set(row.id,row);
    }
  }
  const rows:Row[]=[];
  const metrics:Metrics=[];
  const detail=params.detail.trim().toLowerCase();
  const matches=(values:unknown[])=>!detail || values.some(value=>stringValue(value).toLowerCase().includes(detail));
  const metricsSource=Array.from(recordIndex.values());
  let attendance=0,holds=0,slots=0,allocated=0,unallocated=0;
  const attendees=new Map<string,number>();
  for(const row of metricsSource) {
    const session=row.kind==="session"?row:recordIndex.get(row.parent_id??"")??settingsIndex.get(row.parent_id??"");
    if(params.sessionType&&(!session||(stringValue(session.data.type)||"Class")!==params.sessionType))continue;
    const coach=settingsIndex.get(stringValue(session?.data.instructor))?.title||"";
    const style=stringValue(session?.data.style);
    if(!matches([coach,style]))continue;
    const receipt=balances.get(row.id)??0;
    const visit=inside(row.starts_at)&&["payment_due","reserved","checked_in","completed"].includes(row.status)&&row.kind==="enrollment";
    const visited=visit&&["checked_in","completed"].includes(row.status);
    const capacity=row.kind==="session"&&inside(row.starts_at)&&["open","closed","completed"].includes(row.status)?numberValue(row.data.capacity):null;
    if(capacity===null&&!visit&&!receipt)continue;
    if(visit) holds++;
    slots+=capacity??0;
    if(visited) {
      attendance++;
      if(row.customer_id)attendees.set(row.customer_id,(attendees.get(row.customer_id)||0)+1);
    }
    if(row.kind==="enrollment")allocated+=receipt;else unallocated+=receipt;
    rows.push({id:row.id,title:row.title,date:date.format(new Date(row.starts_at??row.created_at)),status:row.status,
      group:[coach,style].filter(Boolean).join(" · "),count:visit?1:null,capacity,value:0,cash:receipt});
  }
  metrics.push({label:"Check-ins",value:attendance},{label:"Booked seats",value:holds},{label:"Seats offered",value:slots},
    {label:"Members who attended",value:attendees.size},{label:"Members with multiple visits",value:[...attendees.values()].filter(value=>value>1).length});
  const cohorts=must(await db.rpc("app_studio_attendance_cohorts",{p_from:from,p_through:through,p_location:scope||null,
    p_detail:detail,p_session_type:params.sessionType}))?.[0];
  if(cohorts) {
    metrics.push({label:"First visits in period",value:cohorts.first_visits},{label:"Attended the prior period",value:cohorts.previous_members},
      {label:"Returned from the prior period",value:cohorts.returning_members});
    if(cohorts.previous_members)metrics.push({label:"Prior-period retention (%)",value:Math.round(100*cohorts.returning_members/cohorts.previous_members)});
  }
  if(reportCash)metrics.push({label:"Class receipts",value:allocated,money:true},{label:"Other receipts",value:unallocated,money:true});
  rows.sort((a,b)=>b.date.localeCompare(a.date)||a.title.localeCompare(b.title));
  return {rows,metrics,scopeLimited:records.length>=1000,reportCash};
}
