import type { UsageBar, UsageHistory, UsageReading } from "./types.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** The router's clock and this Mac's drift apart, and a page takes a moment to load, so start times never match exactly */
const SAME_START_MS = 5 * MINUTE;
/** Readings are a little late when the Mac is busy, so a bar takes slightly more than its own length */
const SLACK = 1.1;

/** Data used between two moments */
interface Span {
  from: number;
  to: number;
  received: number;
  sent: number;
}

/**
 * What was used between each reading and the next. The router's totals go back to when it last started, so a restart
 * leaves only what came after it. Anything else that doesn't add up, such as someone clearing the totals or another
 * router answering, is left out rather than guessed.
 */
function spans(readings: UsageReading[]): { spans: Span[]; gaps: number[] } {
  const out: Span[] = [];
  const gaps: number[] = [];
  for (let i = 1; i < readings.length; i++) {
    const [a, b] = [readings[i - 1]!, readings[i]!];
    const [from, to] = [Date.parse(a.at), Date.parse(b.at)];
    const [was, is] = [a, b].map((r) => (r.startedAt === null ? null : Date.parse(r.startedAt)));
    const sameRun = a.router === b.router && (was == null || is == null || Math.abs(is - was) <= SAME_START_MS);
    if (sameRun && b.received >= a.received && b.sent >= a.sent) {
      out.push({ from, to, received: b.received - a.received, sent: b.sent - a.sent });
      continue;
    }
    gaps.push(to);
    if (!sameRun && is != null && is > from && is < to) out.push({ from: is, to, received: b.received, sent: b.sent });
  }
  return { spans: out.filter((s) => s.to > s.from), gaps };
}

/** How long each bar lasts, in hours: never less than the time between readings, because nothing finer is known */
export function barHours(hours: number, everyMinutes: number): 1 | 6 | 24 {
  const base = hours <= 24 ? 1 : hours <= 168 ? 6 : 24;
  return ([1, 6, 24] as const).find((h) => h >= base && h * 60 >= everyMinutes) ?? 24;
}

/** Local times at which bars start, and the last one's end. Whole hours, quarter days or days, whatever the clocks do. */
function edges(now: number, hours: number, bar: number): number[] {
  const d = new Date(now - hours * HOUR);
  d.setHours(d.getHours() - (d.getHours() % bar), 0, 0, 0);
  const out = [d.getTime()];
  while (out.at(-1)! <= now) {
    if (bar === 1) d.setTime(d.getTime() + HOUR);
    else d.setHours(d.getHours() + bar);
    out.push(d.getTime());
  }
  return out;
}

/** Turns the router's running totals into bars. Readings are oldest first, and there must be at least one. */
export function usageHistory(readings: UsageReading[], { now, hours, everyMinutes }: { now: number; hours: number; everyMinutes: number }): UsageHistory {
  const bar = barHours(hours, everyMinutes);
  const at = edges(now, hours, bar);
  const start = at[0]!;
  const bars: UsageBar[] = at.slice(1).map((to, i) => ({ from: new Date(at[i]!).toISOString(), to: new Date(to).toISOString(), received: 0, sent: 0, minutes: 0 }));
  const unplaced = { received: 0, sent: 0 };
  const { spans: all, gaps } = spans(readings);
  let since = Math.max(start, Date.parse(readings[0]!.at));
  for (const s of all) {
    const length = s.to - s.from;
    // It could have been used at any time in between, so a bar would be a guess
    if (length > bar * HOUR * SLACK) {
      if (s.from >= start) {
        unplaced.received += s.received;
        unplaced.sent += s.sent;
      } else if (s.to > since) since = s.to; // some of it was before this range, so leave it out and say so
      continue;
    }
    bars.forEach((b, i) => {
      const overlap = Math.min(s.to, at[i + 1]!) - Math.max(s.from, at[i]!);
      if (overlap <= 0) return;
      b.received += (s.received * overlap) / length;
      b.sent += (s.sent * overlap) / length;
      b.minutes += overlap / MINUTE;
    });
  }
  for (const b of bars) [b.received, b.sent, b.minutes] = [Math.round(b.received), Math.round(b.sent), Math.round(b.minutes)];
  const latest = readings.at(-1)!;
  return {
    router: latest.router,
    latestAt: latest.at,
    since: new Date(since).toISOString(),
    barHours: bar,
    bars,
    unplaced: unplaced.received || unplaced.sent ? unplaced : null,
    missing: gaps.some((t) => t >= start),
  };
}
