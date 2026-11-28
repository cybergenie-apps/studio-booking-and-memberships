"use client";

import { useState } from "react";
import { studios,type StudioImportFormat,type StudioSource } from "@/lib/studio-import-format";
import { Failure,messageOf,requestJson } from "./ui";

type Row={row:number;title:string;status:string;detail:string};

export function StudioImport({reload}:{reload:()=>Promise<unknown>}) {
  const [vendor,setVendor]=useState<StudioSource>("Mindbody");
  const [format,setFormat]=useState<StudioImportFormat>("auto");
  const [csv,setCsv]=useState("");
  const [rows,setRows]=useState<Row[]>([]);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  async function submit(preview:boolean) {
    setBusy(true);setError("");
    try {
      setRows(await requestJson<Row[]>("studio/import",{vendor,format,csv,preview}));
      if (!preview) await reload();
    } catch(error) {setError(messageOf(error));}
    finally {setBusy(false);}
  }
  return <>
    <div className="view-heading"><div><h1>Import studio records</h1>
      <p>Bring in members, available class credits, or a standalone pricing catalog from a CSV.</p></div></div>
    <section className="panel feed-panel">
      <div className="panel-heading"><div><h2>Upload an export</h2><p>Preview rows before writing them to the studio.</p></div></div>
      <div className="form-grid studio-import-form">
        <label className="field"><span>Export format</span><select value={vendor}
          onChange={event=>{setVendor(event.target.value as StudioSource);setRows([]);}}>
          {studios.map(item=><option key={item}>{item}</option>)}</select></label>
        <label className="field"><span>Report type</span><select value={format}
          onChange={event=>{setFormat(event.target.value as StudioImportFormat);setRows([]);}}>
          <option value="auto">Detect from columns</option><option value="members">Members and remaining credits</option>
          <option value="pricing">Pricing options only</option></select></label>
        <label className="field"><span>CSV file</span><input type="file" accept=".csv,text/csv"
          onChange={async event=>{setCsv(await event.target.files?.[0]?.text()??"");setRows([]);}}/></label>
        <div className="actions"><button className="button subtle" type="button" disabled={!csv||busy} onClick={()=>submit(true)}>Preview</button>
          <button className="button primary" type="button" disabled={busy||!rows.some(row=>row.status==="ready")} onClick={()=>submit(false)}>
            Import valid rows</button></div>
      </div>
      {error?<Failure>{error}</Failure>:null}
      {rows.length?<ul className="import-results" aria-live="polite">{rows.map(row=><li key={row.row}>
        <strong>Row {row.row} · {row.title} · {row.status}</strong>{row.detail?<div>{row.detail}</div>:null}
      </li>)}</ul>:null}
    </section>
  </>;
}
