const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export interface TimeRange {
  start: number;
  end: number;
}

/**
 * The stretch of time a chart covers: only as much as there's data for, up to `limit` before now. So a few points fill
 * the chart instead of sitting on top of each other at its edge, and it widens as more are collected.
 */
export function fitRange({ first, last, now, limit, minSpan, toLast }: { first: number; last: number; now: number; limit: number; minSpan: number; /** End at the last point, with room around it, rather than now */ toLast: boolean }): TimeRange {
  let start = Math.max(first, now - limit);
  let end = toLast ? last : now;
  const short = minSpan - (end - start);
  if (short > 0) {
    // Widen evenly, but not into the future
    const after = toLast ? Math.min(short / 2, now - end) : 0;
    end += after;
    start -= short - after;
  }
  const pad = (end - start) * 0.04;
  return toLast ? { start: start - pad, end: end + pad } : { start: Math.max(start - pad, now - limit), end };
}

type Unit = "minute" | "day" | "month";
const STEPS: [Unit, number, number][] = [
  ...[1, 2, 5, 10, 15, 30, 60, 120, 180, 360, 720].map((n): [Unit, number, number] => ["minute", n, n * MINUTE]),
  ...[1, 2, 5, 10, 15].map((n): [Unit, number, number] => ["day", n, n * DAY]),
  ...[1, 2, 3, 6].map((n): [Unit, number, number] => ["month", n, n * 30.4 * DAY]),
];

/** Round local times to mark along the bottom, at most about `max` of them */
export function timeTicks({ start, end }: TimeRange, max: number): { t: number; label: string }[] {
  const span = end - start;
  const [unit, n, step] = STEPS.find((s) => span / s[2] <= max) ?? STEPS.at(-1)!;
  const label = (d: Date) => {
    if (unit === "month") return d.toLocaleString(undefined, { month: "short" });
    if (unit === "day") return d.toLocaleString(undefined, span <= 7.5 * DAY ? { weekday: "short" } : { month: "short", day: "numeric" });
    // Over more than a day, midnight says which day it is
    if (span > 1.1 * DAY && d.getHours() === 0) return d.toLocaleString(undefined, { weekday: "short" });
    return d.toLocaleString(undefined, step < HOUR ? { hour: "numeric", minute: "2-digit" } : { hour: "numeric" });
  };
  const out: { t: number; label: string }[] = [];
  const d = new Date(start);
  d.setHours(0, 0, 0, 0);
  if (unit === "month") d.setDate(1);
  while (d.getTime() <= end) {
    if (d.getTime() >= start) out.push({ t: d.getTime(), label: label(d) });
    if (unit === "month") d.setMonth(d.getMonth() + n);
    else if (unit === "day") d.setDate(d.getDate() + n);
    else d.setMinutes(d.getMinutes() + n);
  }
  return out;
}
