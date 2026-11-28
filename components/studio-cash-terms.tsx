"use client";
import { useRef,useState,type FormEvent } from "react";
import type { AppRecord } from "@/lib/model";
import { Failure,messageOf,Money,requestJson } from "./ui";

export function StudioCashTerm({record,reload,onOpen}:{
  record:AppRecord;reload:()=>Promise<unknown>;onOpen:(record:AppRecord)=>void;
}) {
  const key=useRef<string|undefined>(undefined);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  async function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();setBusy(true);setError("");
    const form=new FormData(event.currentTarget);
    key.current??=crypto.randomUUID();
    try{
      const row=await requestJson<AppRecord>("studio/cash-term",{id:record.id,key:key.current,...Object.fromEntries(form)});
      key.current=undefined;
      await reload();onOpen(row);
    }catch(error){setError(messageOf(error));}finally{setBusy(false);}
  }
  return <section className="panel-gap pad-divider"><h3>{record.status==="pending"?"Activate at front desk":"Record a manual renewal"}</h3>
    <p>Record {Money(record.amount_cents)} and set the dates covered by this receipt.</p>
    {error?<Failure>{error}</Failure>:null}
    <form className="form-grid" onSubmit={submit}>
      <label className="field"><span>Term starts</span><input name="from" type="date" required/></label>
      <label className="field"><span>Term ends</span><input name="through" type="date" required/></label>
      <label className="field"><span>Tender</span><select name="tender"><option value="cash">Cash</option>
        <option value="check">Check</option><option value="bank">Bank</option><option value="other">Other</option></select></label>
      <label className="field"><span>Receipt reference</span><input name="reference" maxLength={180} defaultValue=""/></label>
      <button className="button primary" disabled={busy}>Save receipt and term</button>
    </form>
  </section>;
}
