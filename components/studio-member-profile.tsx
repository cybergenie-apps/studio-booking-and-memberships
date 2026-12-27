"use client";

import { useEffect,useState } from "react";
import type { AppRecord } from "@/lib/model";
import { displayDate,Failure,Money,messageOf,requestJson,Status } from "./ui";

import type { MemberProfile } from "@/lib/studio-member-profile";

export function StudioMemberProfile({id,records,zone,onOpen}:{
  id:string;records:AppRecord[];zone:string;onOpen:(row:AppRecord)=>void;
}) {
  const [data,setData]=useState<MemberProfile>();
  const [error,setError]=useState("");
  useEffect(()=>{
    let current=true;
    requestJson<MemberProfile>("studio/member?id="+id).then(result=>{if(current)setData(result);})
      .catch(error=>{if(current)setError(messageOf(error));});
    return ()=>{current=false;};
  },[id]);
  if(error) return <Failure>{error}</Failure>;
  if(!data) return <p role="status">Loading member history…</p>;
  const byId=new Map(records.map(row=>[row.id,row]));
  return <>
    {[true,false].map(upcoming=>{
      const visits=data.visits.filter(row=>row.upcoming===upcoming);
      const title=upcoming?"Upcoming visits":"Visit history";
      return <section className="pad-divider" key={title}><h3>{title}</h3>
        {visits.length?visits.map(visit=><button key={visit.id} className="feed-item" type="button" disabled={!byId.has(visit.id)}
          onClick={()=>{const row=byId.get(visit.id);if(row)onOpen(row);}}>
          <span><strong>{visit.title}</strong><small>{visit.starts?displayDate(visit.starts,zone):"Date to be set"}{
            visit.waiver==="outstanding"?" · Waiver outstanding":visit.waiver?" · Waiver signed "+displayDate(visit.waiver,zone):""
          }</small></span><Status value={visit.status}/>
        </button>):<p className="empty-inline">No {title.toLowerCase()}.</p>}
      </section>;
    })}
    <section className="pad-divider"><h3>Waiver history</h3>
      {data.waiverHistory.map(item=><div className="feed-item" key={item.id}>
        <strong>{item.signedBy}</strong>
        <small>{item.memberVerified?"Member waiver":"Visit waiver"} · {displayDate(item.signedAt,zone)} · Revision {item.revision.split(":").at(-1)}</small>
      </div>)}
      {!data.waiverHistory.length?<p className="empty-inline">No signatures on record.</p>:null}
    </section>
    <section className="pad-divider"><h3>Passes and credits</h3>
      {data.passes.length?data.passes.map(pass=><div key={pass.id} className="feed-item">
        <span><strong>{pass.title}</strong><small>{pass.remaining===null?"Unlimited":pass.remaining+" credits remaining"}{
          pass.expires?" · Expires "+pass.expires:""}</small></span><Status value={pass.status}/>
      </div>):<p className="empty-inline">No passes.</p>}
    </section>
    {data.payments?<section className="pad-divider"><h3>Payment history</h3>
      {data.payments.map((row,index)=><div className="feed-item" key={row.record_id+index}>
        <span><strong>{byId.get(row.record_id)?.title||"Payment"}</strong><small>{row.paid_at?displayDate(row.paid_at,zone):""} · {row.tender}</small></span>
        {Money(row.amount-row.refunded)}
      </div>)}
      {!data.payments.length?<p className="empty-inline">No payments.</p>:null}
    </section>:null}
  </>;
}
