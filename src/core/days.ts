/** A "day" runs 04:00–03:59 local time, so a 00:30 dinner belongs to the previous day. */
export const DAY_START_HOUR = 4;

function parts(now: Date, timeZone: string, opts: Intl.DateTimeFormatOptions): Record<string, string> {
  const out: Record<string, string> = {};
  for (const p of new Intl.DateTimeFormat("en-CA", { timeZone, ...opts }).formatToParts(now)) out[p.type] = p.value;
  return out;
}

/** "YYYY-MM-DD" of the tracking day `now` belongs to in `timeZone`. */
export function dayKey(now: Date, timeZone: string): string {
  const p = parts(new Date(now.getTime() - DAY_START_HOUR * 3600_000), timeZone, {
    year: "numeric", month: "2-digit", day: "2-digit",
  });
  return `${p.year}-${p.month}-${p.day}`;
}

/** "HH:MM", 24h, in `timeZone`. */
export function localTime(now: Date, timeZone: string): string {
  const p = parts(now, timeZone, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  return `${p.hour}:${p.minute}`;
}

const toUtc = (day: string) => {
  const [y, m, d] = day.split("-").map(Number);
  return Date.UTC(y, m - 1, d);
};
const fromUtc = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export function addDays(day: string, n: number): string {
  return fromUtc(toUtc(day) + n * 86_400_000);
}

/** 0 = Monday … 6 = Sunday */
export function weekdayIndex(day: string): number {
  return (new Date(toUtc(day)).getUTCDay() + 6) % 7;
}

/** The 7 day keys Monday..Sunday of the week containing `day`. */
export function weekDays(day: string): string[] {
  const monday = addDays(day, -weekdayIndex(day));
  return Array.from({ length: 7 }, (_, i) => addDays(monday, i));
}

/** Current UTC offset of `timeZone` in minutes (e.g. 120 for Cyprus in winter). */
export function tzOffsetMinutes(now: Date, timeZone: string): number {
  const p = parts(now, timeZone, {
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  });
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute);
  return Math.round((asUtc - Math.floor(now.getTime() / 60_000) * 60_000) / 60_000);
}

// Zones offered as "what time is it for you?" buttons. The EU ones switch DST on the same dates, so whichever
// has the right offset today stays right all year. Known gap: Moscow (no DST) picked in summer resolves to Athens.
export const EUROPE_ZONES = ["Europe/Lisbon", "Europe/Berlin", "Europe/Athens", "Europe/Moscow"];

/**
 * Time zone from the clock time the user sees ("22:15"): the offset is local − UTC, rounded to 15 min.
 * European zones are preferred; any IANA zone with that offset right now is the fallback.
 */
export function zoneFromLocalTime(now: Date, hhmm: string): string | null {
  const m = hhmm.trim().match(/^(\d{1,2})(?:[:.\s](\d{2}))?$/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2] ?? 0);
  if (h > 23 || min > 59) return null;
  const utcMin = now.getUTCHours() * 60 + now.getUTCMinutes();
  let diff = h * 60 + min - utcMin;
  if (diff > 14 * 60) diff -= 24 * 60;
  if (diff < -12 * 60) diff += 24 * 60;
  const offset = Math.round(diff / 15) * 15;
  const all = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [];
  const candidates = [...EUROPE_ZONES, ...all.filter((z) => z.startsWith("Europe/")), ...all];
  return candidates.find((z) => tzOffsetMinutes(now, z) === offset) ?? null;
}
