"use client";

import { useState } from "react";
import type { PublicOffer } from "@/lib/model";
import { stringValue } from "@/lib/model";
import { localInput } from "@/lib/validation";

export function StudioTimetable({offers,zone,render}:{
  offers:PublicOffer[];zone:string;render:(row:PublicOffer)=>React.ReactNode;
}) {
  const [location,setLocation]=useState("");
  const [day,setDay]=useState("");
  const [instructor,setInstructor]=useState("");
  const [style,setStyle]=useState("");
  const [level,setLevel]=useState("");
  const [time,setTime]=useState("");
  const keys=["location_name","instructor_name","style","level"] as const;
  const options=keys.map(key=>[...new Set(offers.map(row=>stringValue(row.detail[key])).filter(Boolean))].sort());
  const filters=[
    {key:keys[0],label:"Location",value:location,set:setLocation},
    {key:keys[1],label:"Instructor",value:instructor,set:setInstructor},
    {key:keys[2],label:"Class style",value:style,set:setStyle},
    {key:keys[3],label:"Level",value:level,set:setLevel},
  ] as const;
  const visible=offers.filter(row=>{
    if(!filters.every(filter=>!filter.value || row.detail[filter.key]===filter.value)) return false;
    const local=row.starts_at?localInput(row.starts_at,stringValue(row.detail.timezone)||zone):"";
    return (!day || local.startsWith(day)) && (!time || local.slice(11,16)>=time);
  });
  return <>
    <div className="form-grid panel-gap studio-timetable-filters">
      {filters.map((filter,index)=><label className="field" key={filter.key}><span>{filter.label}</span>
        <select value={filter.value} onChange={event=>filter.set(event.target.value)}><option value="">Any</option>
          {options[index].map(item=><option key={item}>{item}</option>)}</select></label>)}
      <label className="field"><span>Date</span><input type="date" value={day} onChange={event=>setDay(event.target.value)}/></label>
      <label className="field"><span>Starts after</span><input type="time" value={time} onChange={event=>setTime(event.target.value)}/></label>
    </div>
    {visible.length ? visible.map(render) : <p className="empty-inline" role="status">No sessions match these filters.</p>}
  </>;
}
