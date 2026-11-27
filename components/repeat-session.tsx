"use client";

import { useState, type FormEvent } from "react";
import type { AppRecord } from "@/lib/model";
import { weeklySlots, type SeriesResult } from "@/lib/weekly-sessions";
import { displayDate, Failure, Glyph, messageOf, requestJson } from "./ui";

const resultLabels = {
  created:"Created",
  already_scheduled:"Already scheduled",
  conflict:"Scheduling conflict",
  unavailable:"Unavailable time",
};

export function RepeatSession({record,zone,reload}:{record:AppRecord;zone:string;reload:()=>Promise<unknown>}) {
  const [count,setCount] = useState("4");
  const [results,setResults] = useState<SeriesResult[]>([]);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState("");
  const weeks = Number(count);
  const valid = Number.isInteger(weeks) && weeks >= 1 && weeks <= 12;
  const slots = valid ? weeklySlots(record.starts_at!,record.ends_at!,zone,weeks) : [];
  const canCreate = slots.some((slot) => !slot.issue);

  async function create(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!valid || !canCreate) return;
    setBusy(true);
    setError("");
    try {
      setResults(await requestJson<SeriesResult[]>("sessions/repeat",{
        id:record.id,version:record.version,count:weeks,
      }));
      await reload();
    } catch (failure) {
      setError(messageOf(failure));
    } finally {
      setBusy(false);
    }
  }

  return <section>
    <h3>Repeat this session weekly</h3>
    <p>Copies keep the local time, instructor, room, price, capacity, and public booking setting.</p>
    <form onSubmit={create}>
      <label className="field"><span>Number of weekly copies</span>
        <input aria-label="Number of weekly copies" value={count} type="number" min={1} max={12} required disabled={busy}
          onChange={(event) => {setCount(event.target.value);setResults([]);setError("");}}/>
      </label>
      {slots.length ? <ul className="series-preview">
        {slots.map((slot) => <li key={slot.day}>
          {slot.issue ? displayDate(slot.day,"UTC",false) + " · " + slot.issue : displayDate(slot.startsAt,zone)}
        </li>)}
      </ul> : null}
      <button type="submit" className="button primary" disabled={!canCreate || busy}>
        <Glyph name="repeat" size={17}/> {busy ? "Creating copies…" : "Create weekly copies"}
      </button>
    </form>
    {error ? <Failure>{error}</Failure> : null}
    {results.length ? <div role="status" className="panel-gap">
      <h3>Series results</h3>
      <ul className="series-preview">{results.map(({day,state,detail}) => <li key={day}>
        <strong>{displayDate(day,"UTC",false)} · {resultLabels[state]}</strong>{detail ? <small>{detail}</small> : null}
      </li>)}</ul>
    </div> : null}
  </section>;
}
