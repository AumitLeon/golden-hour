// Everything the user sees is in the *location's* local time, not the
// browser's. We carry the location's UTC offset (from Open-Meteo, or a
// longitude-based guess until that arrives) and do all the math in UTC.

export const MINUTES_PER_DAY = 24 * 60;

/** "YYYY-MM-DD" for the given instant in a zone with this UTC offset. */
export function localDateString(instant: Date, offsetSec: number): string {
  const d = new Date(instant.getTime() + offsetSec * 1000);
  return d.toISOString().slice(0, 10);
}

/** Minutes since local midnight for the given instant. */
export function localMinutes(instant: Date, offsetSec: number): number {
  const d = new Date(instant.getTime() + offsetSec * 1000);
  return d.getUTCHours() * 60 + d.getUTCMinutes();
}

/** The UTC instant for local `date` at `minutes` past local midnight. */
export function instantFor(date: string, minutes: number, offsetSec: number): Date {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d) + minutes * 60_000 - offsetSec * 1000);
}

export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

export function fmtMinutes(minutes: number): string {
  const m = ((Math.round(minutes) % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

/** Local "HH:MM" for an instant, or an em dash for invalid dates (polar day/night). */
export function fmtInstant(instant: Date | null | undefined, offsetSec: number): string {
  if (!instant || Number.isNaN(instant.getTime())) return "—";
  return fmtMinutes(localMinutes(instant, offsetSec));
}

/** Rough offset from longitude, used before real timezone data arrives. */
export function guessOffsetSec(lon: number): number {
  return Math.round(lon / 15) * 3600;
}

export function fmtDateLong(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
}

/** UTC offset (seconds) of an IANA zone at a given instant, via Intl. */
export function zoneOffsetSec(timeZone: string, instant: Date): number | null {
  try {
    const parts = new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "longOffset" }).formatToParts(instant);
    const name = parts.find((p) => p.type === "timeZoneName")?.value ?? "";
    if (name === "GMT") return 0;
    const m = name.match(/GMT([+-])(\d{1,2})(?::(\d{2}))?/);
    if (!m) return null;
    const s = (Number(m[2]) * 3600 + Number(m[3] ?? 0) * 60) * (m[1] === "-" ? -1 : 1);
    return s;
  } catch {
    return null;
  }
}

/** Short zone label at an instant, e.g. "CEST" or "GMT+2" depending on locale data. */
export function zoneAbbrev(timeZone: string, instant: Date): string | null {
  try {
    const parts = new Intl.DateTimeFormat(undefined, { timeZone, timeZoneName: "short" }).formatToParts(instant);
    return parts.find((p) => p.type === "timeZoneName")?.value ?? null;
  } catch {
    return null;
  }
}
