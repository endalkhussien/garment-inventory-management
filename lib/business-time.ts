/**
 * Business-day boundaries in the shops' time zone.
 *
 * The server may run in UTC (Vercel). "Today" and daily totals must follow
 * the shops' clock instead, or sales made around midnight land on the
 * wrong day.
 */
export const BUSINESS_TIME_ZONE =
  process.env.BUSINESS_TIME_ZONE?.trim() || "Africa/Addis_Ababa";

type Ymd = { year: number; month: number; day: number };

const partsFormatter = new Intl.DateTimeFormat("en-US", {
  timeZone: BUSINESS_TIME_ZONE,
  hourCycle: "h23",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});

function zonedParts(instant: Date) {
  const map: Record<string, number> = {};
  for (const p of partsFormatter.formatToParts(instant)) {
    if (p.type !== "literal") map[p.type] = Number(p.value);
  }
  return map as {
    year: number;
    month: number;
    day: number;
    hour: number;
    minute: number;
    second: number;
  };
}

/** Milliseconds the business zone is ahead of UTC at `instant`. */
function offsetMs(instant: Date): number {
  const p = zonedParts(instant);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(instant.getTime() / 1000) * 1000;
}

/** Calendar date in the business zone. */
export function businessDate(instant: Date = new Date()): Ymd {
  const p = zonedParts(instant);
  return { year: p.year, month: p.month, day: p.day };
}

/** The UTC instant at which a business-zone calendar day starts. */
export function startOfBusinessDate({ year, month, day }: Ymd): Date {
  const guess = Date.UTC(year, month - 1, day);
  const first = guess - offsetMs(new Date(guess));
  // Re-check once in case the offset differs at the real start (DST).
  return new Date(guess - offsetMs(new Date(first)));
}

/** Start of a business day given as "YYYY-MM-DD" (e.g. from a date input); null if invalid. */
export function startOfBusinessDayKey(key: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key.trim());
  if (!m) return null;
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const check = new Date(Date.UTC(year, month - 1, day));
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null;
  return startOfBusinessDate({ year, month, day });
}

/** Start of today (or `daysAgo` days before today) in the business zone. */
export function startOfBusinessDay(daysAgo = 0, now: Date = new Date()): Date {
  const d = businessDate(now);
  const shifted = new Date(Date.UTC(d.year, d.month - 1, d.day - daysAgo));
  return startOfBusinessDate({
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
  });
}

/** Start of the current month in the business zone. */
export function startOfBusinessMonth(now: Date = new Date()): Date {
  const d = businessDate(now);
  return startOfBusinessDate({ year: d.year, month: d.month, day: 1 });
}

/** "YYYY-MM-DD" of an instant in the business zone. */
export function businessDayKey(instant: Date): string {
  const d = businessDate(instant);
  return `${d.year}-${String(d.month).padStart(2, "0")}-${String(d.day).padStart(2, "0")}`;
}

/** Day keys from `from` up to and including today, oldest first. */
export function businessDayKeys(from: Date, now: Date = new Date()): string[] {
  const keys: string[] = [];
  const start = businessDate(from);
  const end = businessDayKey(now);
  for (let i = 0; i < 400; i += 1) {
    const d = new Date(Date.UTC(start.year, start.month - 1, start.day + i));
    const key = d.toISOString().slice(0, 10);
    keys.push(key);
    if (key >= end) break;
  }
  return keys;
}
