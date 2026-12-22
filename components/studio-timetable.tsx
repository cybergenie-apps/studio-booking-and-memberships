"use client";

import type { PublicOffer } from "@/lib/model";
import { stringValue } from "@/lib/model";
import { localInput } from "@/lib/validation";

const fields=[
  {key:"location_name",label:"Location"},{key:"instructor_name",label:"Instructor"},
  {key:"style",label:"Class style"},{key:"level",label:"Level"},
] as const;

export const emptyTimetableFilters={location_name:"",instructor_name:"",style:"",level:"",day:"",time:""};
export type TimetableFilters=typeof emptyTimetableFilters;

export function matchingSessions(offers:PublicOffer[],filters:TimetableFilters,zone:string) {
  return offers.filter(row=>{
    if (!fields.every(({key})=>!filters[key] || row.detail[key]===filters[key])) return false;
    const local=row.starts_at?localInput(row.starts_at,stringValue(row.detail.timezone)||zone):"";
    return (!filters.day || local.startsWith(filters.day)) && (!filters.time || local.slice(11,16)>=filters.time);
  });
}

export function StudioTimetable({offers,visible,filters,onChange,render}:{
  offers:PublicOffer[];visible:PublicOffer[];filters:TimetableFilters;
  onChange:(filters:TimetableFilters)=>void;render:(row:PublicOffer)=>React.ReactNode;
}) {
  return <>
    <div className="form-grid panel-gap studio-timetable-filters">
      {fields.map(({key,label})=><label className="field" key={key}><span>{label}</span>
        <select aria-label={label} value={filters[key]} onChange={event=>onChange({...filters,[key]:event.target.value})}><option value="">Any</option>
          {[...new Set(offers.map(row=>stringValue(row.detail[key])).filter(Boolean))].sort().map(item=><option key={item}>{item}</option>)}</select></label>)}
      <label className="field"><span>Date</span><input type="date" value={filters.day} onChange={event=>onChange({...filters,day:event.target.value})}/></label>
      <label className="field"><span>Starts after</span><input type="time" value={filters.time} onChange={event=>onChange({...filters,time:event.target.value})}/></label>
    </div>
    {visible.length ? visible.map(render) : <p className="empty-inline" role="status">No sessions match these filters.</p>}
  </>;
}
