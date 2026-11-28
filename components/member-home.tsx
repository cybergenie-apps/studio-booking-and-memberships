"use client";

import { useState } from "react";
import type { AppRecord } from "@/lib/model";
import { stringValue } from "@/lib/model";
import { displayDate,Failure,Glyph,messageOf,requestJson,Status } from "./ui";
import { AttendanceProgress } from "./attendance-progress";

export function MemberHome({records,zone}:{records:AppRecord[];zone:string}) {
  const [clock] = useState(Date.now);
  const [busy,setBusy] = useState("");
  const [error,setError] = useState("");
  const sessions = records.filter(row=>row.kind==="enrollment");
  const passes = records.filter(row=>row.kind==="pass");
  const upcoming = sessions.filter(row=>Date.parse(row.starts_at ?? "")>=clock &&
    ["reserved","payment_due","waitlisted"].includes(row.status)).sort((a,b)=>a.starts_at!.localeCompare(b.starts_at!));
  const past = sessions.filter(row=>!upcoming.includes(row)).sort((a,b)=>(b.starts_at??"").localeCompare(a.starts_at??""));

  async function open(row:AppRecord) {
    setBusy(row.id);setError("");
    try {
      const link=await requestJson<{url:string}>("member/item",{id:row.id});
      window.location.assign(link.url);
    } catch(error) {setError(messageOf(error));setBusy("");}
  }

  const groups = [
    {name:"Upcoming bookings",items:upcoming,empty:"Your next classes will appear here."},
    {name:"Memberships and class packs",items:passes,empty:"You have no passes yet."},
    {name:"Visit history",items:past,empty:"Past classes and bookings will appear here."},
  ];
  return <>
    <div className="view-heading"><div><h1>Overview</h1><p>Manage your schedule, passes and billing in one place.</p></div>
      <a className="button primary" href="/request"><Glyph name="calendar" size={16}/> Browse classes</a></div>
    {error ? <Failure>{error}</Failure>:null}
    <div className="overview-grid">{groups.map(group=><section className="panel feed-panel" key={group.name}>
      <div className="panel-heading"><div><h2>{group.name}</h2></div></div>
      {group.items.length ? <div className="feed-list">{group.items.map(row=><button type="button" key={row.id} className="feed-item"
        disabled={busy===row.id} onClick={()=>open(row)}>
        <span><strong>{row.title}</strong><small>{row.kind==="pass" ? row.data.unlimited ? "Unlimited classes"
          : String(row.data.remaining_credits ?? row.data.credits ?? 0)+" credits remaining"
          : displayDate(row.starts_at,stringValue(row.data.timezone) || zone)}</small></span>
        <Status value={row.status}/>
      </button>)}</div>:<p className="empty-inline">{group.empty}</p>}
    </section>)}</div>
    <AttendanceProgress visits={sessions.map(row=>({starts:row.starts_at,status:row.status}))} zone={zone}/>
  </>;
}
