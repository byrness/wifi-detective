import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { fitRange, timeTicks } from "../client/src/timeAxis.ts";

const MINUTE = 60_000;
const DAY = 1440 * MINUTE;
const now = new Date(2026, 5, 17, 14, 30).getTime(); // local time, away from clock changes
const ago = (minutes: number) => now - minutes * MINUTE;

describe("a chart's time range", () => {
  const tests = (first: number, last: number) => fitRange({ first, last, now, limit: 30 * DAY, minSpan: 10 * MINUTE, toLast: true });
  const place = (t: number, r: { start: number; end: number }) => (t - r.start) / (r.end - r.start);

  test("a few minutes of tests fill the chart, even days later", () => {
    for (const later of [0, 3 * 1440]) {
      const r = tests(ago(20 + later), ago(5 + later));
      assert.ok(place(ago(20 + later), r) < 0.05 && place(ago(5 + later), r) > 0.95);
    }
  });
  test("one test still gets a sensible stretch of time around it", () => {
    const r = tests(ago(60), ago(60));
    assert.ok(r.end - r.start >= 10 * MINUTE && Math.abs(place(ago(60), r) - 0.5) < 0.01);
    assert.ok(tests(now, now).end - now < MINUTE, "but not far into the future");
  });
  test("signal readings run up to now, and never past the chosen range", () => {
    const signal = (first: number) => fitRange({ first, last: ago(3), now, limit: DAY, minSpan: 60 * MINUTE, toLast: false });
    assert.deepEqual(signal(ago(5)).end, now);
    assert.ok(now - signal(ago(5)).start >= 60 * MINUTE);
    assert.ok(now - signal(ago(300)).start < 320 * MINUTE);
    assert.equal(signal(ago(1439)).start, now - DAY);
  });
});

test("there are a readable number of time marks for any length", () => {
  for (const minutes of [10, 25, 60, 200, 600, 1440, 2 * 1440, 4 * 1440, 7 * 1440, 12 * 1440, 30 * 1440, 100 * 1440, 365 * 1440])
    for (const max of [4, 7]) {
      const ticks = timeTicks({ start: ago(minutes), end: now }, max);
      assert.ok(ticks.length >= 1 && ticks.length <= max + 1, `${minutes} minutes, at most ${max}: ${ticks.length}`);
      assert.ok(ticks.every((t, i) => t.label !== ticks[i - 1]?.label), `${minutes} minutes: ${ticks.map((t) => t.label)}`);
    }
});
