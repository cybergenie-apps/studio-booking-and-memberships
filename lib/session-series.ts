import type { Profile } from "./model";
import { stringValue } from "./model";
import { admin, must } from "./database";
import { stableUuid } from "./operations";
import { AppError } from "./validation";
import { assertOperator, assertReader, defaultZone, draftFor, entityFor, prepareRecord, recordById } from "./records";
import { weeklySlots, type SeriesResult } from "./weekly-sessions";

export async function createSessionSeries(profile: Profile, id: string, version: number, count: number) {
  assertOperator(profile);
  const db = admin();
  const source = await recordById(db,id);
  assertReader(profile,source);
  if (source.kind !== "session" || source.status !== "open" || !source.starts_at || !source.ends_at ||
    Date.parse(source.starts_at) <= Date.now()) {
    throw new AppError("Use an open session with an upcoming start time.",409,"SCHEDULE");
  }
  if (source.version !== version) throw new AppError("This session changed. Reopen it before creating copies.",409,"STALE");

  const location = source.location_id ? await recordById(db,source.location_id) : null;
  const zone = stringValue(location?.data.timezone) || stringValue(source.data.timezone) || defaultZone;
  const slots = weeklySlots(source.starts_at,source.ends_at,zone,count);
  const copies = [];
  const base = draftFor(entityFor("session"),"session",source.data,source.title);
  for (const slot of slots) {
    if (slot.issue) {
      copies.push({day:slot.day,issue:slot.issue});
      continue;
    }
    const prepared = await prepareRecord(db,{
      ...base,
      id:stableUuid("weekly-session:"+source.id+":"+slot.day),
      status:"open",
      data:{...base.data,starts_at:slot.startsAt,ends_at:slot.endsAt},
    },undefined,profile);
    copies.push({day:slot.day,row:prepared.row,resources:prepared.resources});
  }

  return must(await db.rpc("app_create_session_series",{
    p_actor:profile.id,p_source:id,p_version:version,p_copies:copies,
  })) as SeriesResult[];
}
