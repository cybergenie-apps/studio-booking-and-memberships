"use client";
import { useState } from "react";
import { stringValue,type AppRecord } from "@/lib/model";
import { displayDate,Failure,Glyph,messageOf,requestJson,Status } from "./ui";

export function StudioRoster({session,records,previewChange,onOpen,reload,zone}:{
  session:AppRecord;records:AppRecord[];previewChange:string;onOpen:(row:AppRecord)=>void;reload:()=>Promise<unknown>;zone:string;
}) {
  const [busy,setBusy]=useState("");
  const [error,setError]=useState("");
  const rows=records.filter(row=>row.kind==="enrollment"&&row.parent_id===session.id);
  const people=new Map(records.filter(row=>row.kind==="customer").map(row=>[row.id,row.title]));
  const affected=rows.filter(row=>["reserved","payment_due","waitlisted"].includes(row.status)).length;
  async function checkIn(row:AppRecord) {
    setBusy(row.id);setError("");
    try {
      await requestJson("record",{id:row.id,kind:row.kind,title:row.title,version:row.version,status:"checked_in",data:{}});
      await reload();
    }catch(error){setError(messageOf(error));}finally{setBusy("");}
  }
  return <section className="panel-gap pad-divider">
    <div className="panel-heading"><div><h3>Class roster</h3><p>{rows.length} registrations{session.starts_at?" · "+displayDate(session.starts_at,zone):""}</p></div></div>
    {previewChange?<p className="notice">Saving this {previewChange} will affect {affected} active {affected===1?"registration":"registrations"}.
      Review the roster below before saving.</p>:null}
    {error?<Failure>{error}</Failure>:null}
    <div className="feed-list">
      {rows.map(row=><div className="feed-item" key={row.id}>
        <span><strong>{stringValue(row.data.attendee_name)||people.get(row.customer_id??"")||row.title}</strong>
          <small>{row.data.attendee_waiver==="signed"?"Waiver signed":row.data.attendee_waiver==="required"?"Waiver required":""}</small></span>
        <Status value={row.status}/>
        <div className="actions">
          {row.status==="reserved"?<button type="button" className="button primary small" disabled={!!busy||row.data.attendee_waiver==="required"}
            onClick={()=>void checkIn(row)}><Glyph name="check" size={14}/> Check in</button>:null}
          <button type="button" className="button subtle small" onClick={()=>onOpen(row)}>Open</button>
        </div>
      </div>)}
      {!rows.length?<p className="empty-inline">No registrations are recorded.</p>:null}
    </div>
  </section>;
}
