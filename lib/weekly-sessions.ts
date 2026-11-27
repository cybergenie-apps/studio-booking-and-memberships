import { localInput, toInstant } from "./validation";

export type WeeklySlot = {day: string; startsAt: string; endsAt: string; issue?: string};
export type SeriesResult = {day: string; state: "created" | "already_scheduled" | "conflict" | "unavailable"; detail?: string};

function shiftLocalDate(local: string, days: number) {
  const next = new Date(local.slice(0,10) + "T00:00:00Z");
  next.setUTCDate(next.getUTCDate() + days);
  return next.toISOString().slice(0,10) + local.slice(10);
}

export function weeklySlots(start: string, end: string, zone: string, count: number): WeeklySlot[] {
  const localStart = localInput(start, zone);
  const localEnd = localInput(end, zone);
  if (!localStart || !localEnd) return [];

  return Array.from({length:count}, (_, index) => {
    const offset = 7 * (index + 1);
    const startLocal = shiftLocalDate(localStart, offset);
    const endLocal = shiftLocalDate(localEnd, offset);
    const day = startLocal.slice(0,10);
    try {
      const startsAt = toInstant(startLocal, zone);
      const endsAt = toInstant(endLocal, zone);
      if (Date.parse(endsAt) <= Date.parse(startsAt)) {
        return {day,startsAt:"",endsAt:"",issue:"This local time range is unavailable."};
      }
      return {day,startsAt,endsAt};
    } catch {
      return {day,startsAt:"",endsAt:"",issue:"This local time is skipped by a clock change."};
    }
  });
}
