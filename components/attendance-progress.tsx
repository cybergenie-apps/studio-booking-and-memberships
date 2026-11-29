"use client";

import { useState } from "react";

type Visit={starts:string|null;status:string};

function dayStart(day:string) {return new Date(day+"T12:00:00.000Z");}
function monday(day:string) {
  const date=dayStart(day);
  date.setUTCDate(date.getUTCDate()-(date.getUTCDay()+6)%7);
  return date.toISOString().slice(0,10);
}

export function AttendanceProgress({visits,zone}:{visits:Visit[];zone:string}) {
  const [today]=useState(()=>new Date());
  const formatter=new Intl.DateTimeFormat("sv-SE",{timeZone:zone,dateStyle:"short"});
  const activeWeek=monday(formatter.format(today));
  const weeks=Array.from({length:12},(_,index)=>{
    const date=dayStart(activeWeek);
    date.setUTCDate(date.getUTCDate()-7*(11-index));
    return date.toISOString().slice(0,10);
  });
  const data=new Map(weeks.map(day=>[day,0]));
  for(const visit of visits) {
    if(!visit.starts||!["checked_in","completed"].includes(visit.status))continue;
    const date=new Date(visit.starts);
    if(!Number.isFinite(date.getTime())||date>today)continue;
    const week=monday(formatter.format(date));
    if(data.has(week))data.set(week,(data.get(week)??0)+1);
  }
  const values=[...data.values()];
  let running=0,best=0;
  for(const [index,value] of values.entries()){
    if(!value&&index===values.length-1)break;
    running=value?running+1:0;
    best=Math.max(best,running);
  }
  return <section className="panel feed-panel panel-gap" aria-labelledby="attendance-progress-heading">
    <div className="panel-heading"><div><h2 id="attendance-progress-heading">Attendance progress</h2>
      <p>Checked-in and completed visits over the last 12 studio weeks, including this week.</p></div></div>
    <dl className="read-grid pad">
      <div><dt>Visits</dt><dd>{values.reduce((sum,count)=>sum+count,0)}</dd></div>
      <div><dt>Current weekly streak</dt><dd>{running} {running===1?"week":"weeks"}</dd></div>
      <div><dt>Longest streak in this period</dt><dd>{best} {best===1?"week":"weeks"}</dd></div>
    </dl>
    <details className="pad"><summary>Visits by week</summary>
      <ol>{[...data.entries()].reverse().map(([day,visits])=><li key={day}>
        {new Intl.DateTimeFormat("en-US",{month:"short",day:"numeric",timeZone:"UTC"}).format(dayStart(day))}
        {" · "}{visits} {visits===1?"visit":"visits"}</li>)}</ol>
    </details>
  </section>;
}
