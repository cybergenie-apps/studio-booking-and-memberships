"use client";

import { useState } from "react";
import type { AppRecord } from "@/lib/model";
import { Glyph } from "./ui";

export function StudioSetup({records,onNavigate}:{records:AppRecord[];onNavigate:(screen:string)=>void}) {
  const [openedAt]=useState(()=>Date.now());
  const locations=records.filter(row=>row.kind==="location"&&row.status==="active");
  const sessions=records.filter(row=>row.kind==="session"&&row.status==="open"&&row.data.public===true
    && Date.parse(row.starts_at??"")>openedAt);
  const booked=records.some(row=>row.kind==="enrollment"&&["reserved","checked_in","completed"].includes(row.status));
  const steps=[
    {label:"Set up a studio",detail:"Set the studio name, address and local time zone.",done:locations.length>0,
      path:"location",action:"Open studio settings"},
    {label:"Publish a class",detail:"Create an upcoming class with a room, time and capacity. Turn on its public listing.",
      done:sessions.length>0,path:"session",action:"Open classes and appointments"},
    {label:"Review the first booking",detail:"Open the public timetable to see the class as a member. Review a reservation in the roster.",
      done:booked,path:"enrollment",action:"Open enrollments"},
  ];
  return <>
    <div className="view-heading"><div><h1>Studio setup</h1><p>{steps.filter(step=>step.done).length} of {steps.length} steps ready.</p></div></div>
    <section className="panel feed-panel">
      <ol className="studio-setup-steps">
        {steps.map(step=><li key={step.path}>
          <span className="feature-icon" aria-hidden="true"><Glyph name={step.done?"check":"list"}/></span>
          <div><h2>{step.label}</h2><p>{step.detail}</p><small>{step.done?"Ready":"To do"}</small></div>
          <button type="button" className="button subtle" onClick={()=>onNavigate(step.path)}>{step.action}</button>
        </li>)}
      </ol>
    </section>
    <div className="actions panel-gap">
      <a className="button primary" href="/request">Open public timetable <Glyph name="right" size={16}/></a>
      <button type="button" className="button subtle" onClick={()=>onNavigate("waiver")}>Review waivers</button>
    </div>
    <p className="muted panel-gap">Use a local demo to try a reservation. Production billing and sending are configured during deployment.</p>
  </>;
}
