import assert from "node:assert/strict";
import { test } from "node:test";
import type { UsageReading } from "../shared/types.ts";
import { barHours, usageHistory } from "../shared/usage.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const now = new Date(2026, 0, 14, 15, 30).getTime(); // local, as bars are
const STARTED = now - 500 * HOUR;

/** `ago` is in hours */
const reading = (ago: number, received: number, startedAt: number | null = STARTED, router = "EX-3000"): UsageReading => ({
  at: new Date(now - ago * HOUR).toISOString(),
  router,
  startedAt: startedAt === null ? null : new Date(startedAt).toISOString(),
  received,
  sent: received / 10,
});
const history = (readings: UsageReading[], hours = 24, everyMinutes = 60) => usageHistory(readings, { now, hours, everyMinutes });
const used = (u: ReturnType<typeof history>) => u.bars.filter((b) => b.minutes).map((b) => [new Date(b.from).getHours(), b.received, b.minutes]);

test("what's used between two readings is shared between the hours it covers", () => {
  const u = history([reading(2, 1000), reading(1, 1600), reading(0, 1600)]);
  assert.deepEqual(used(u), [[13, 300, 30], [14, 300, 60], [15, 0, 30]]);
  assert.equal(u.unplaced, null);
  assert.equal(u.missing, false);
  assert.equal(u.since, new Date(now - 2 * HOUR).toISOString());
  assert.equal(u.bars.reduce((n, b) => n + b.sent, 0), 60);
});

test("one reading says nothing about use yet", () => {
  const u = history([reading(0, 5_000_000)]);
  assert.deepEqual(used(u), []);
  assert.equal(u.unplaced, null);
});

test("readings too far apart aren't guessed at, but a longer range can show them", () => {
  const readings = [reading(9, 1000), reading(1, 9000), reading(0, 9500)];
  const u = history(readings);
  assert.deepEqual(u.unplaced, { received: 8000, sent: 800 });
  assert.equal(u.bars.reduce((n, b) => n + b.received, 0), 500);
  const month = history(readings, 720);
  assert.equal(month.unplaced, null);
  assert.equal(month.bars.at(-1)!.received, 8500);
});

test("a gap that began before the range is left out, and the figures start after it", () => {
  const u = history([reading(60, 1000), reading(2, 90_000), reading(1, 90_100)]);
  assert.equal(u.unplaced, null);
  assert.equal(u.since, new Date(now - 2 * HOUR).toISOString());
  assert.equal(u.bars.reduce((n, b) => n + b.received, 0), 100);
});

test("after a restart, only what came since counts", () => {
  const restarted = now - 0.5 * HOUR;
  for (const total of [400, 80_000]) {
    // Even when the new total has already passed the old one
    const u = history([reading(1, 50_000), reading(0, total, restarted)]);
    assert.deepEqual(used(u), [[15, total, 30]]);
    assert.equal(u.missing, true);
  }
});

test("totals that don't add up are left out rather than guessed", () => {
  const cleared = [reading(1, 50_000), reading(0, 400)];
  const unknownStart = [reading(1, 50_000, null), reading(0, 400, null)];
  const otherRouter = [reading(1, 50_000), reading(0, 90_000, STARTED - 90 * HOUR, "EX-9000")];
  for (const readings of [cleared, unknownStart, otherRouter]) {
    const u = history(readings);
    assert.deepEqual(used(u), []);
    assert.equal(u.missing, true);
  }
  assert.deepEqual(used(history([reading(0.5, 100, null), reading(0, 400, null)])), [[15, 300, 30]], "no start time is fine while they rise");
  assert.deepEqual(used(history([reading(0.5, 100), reading(0, 400, STARTED + 2 * MINUTE)])), [[15, 300, 30]], "clocks drift a little");
});

test("bars are never shorter than the time between readings", () => {
  assert.deepEqual([barHours(24, 0), barHours(24, 15), barHours(24, 60), barHours(24, 360), barHours(24, 1440)], [1, 1, 1, 6, 24]);
  assert.deepEqual([barHours(168, 60), barHours(168, 1440), barHours(720, 15)], [6, 24, 24]);
  const late = history([reading(24.02, 0), reading(0, 2400)], 24, 1440);
  assert.equal(late.unplaced, null, "a reading that's a little late still fits");
});

test("bars line up with the clock, touch each other and reach now", () => {
  for (const [hours, every] of [[24, 60], [24, 360], [168, 60], [720, 60]] as const) {
    const { bars, barHours: bar } = history([reading(0, 1)], hours, every);
    assert.ok(Date.parse(bars[0]!.from) <= now - hours * HOUR && Date.parse(bars.at(-1)!.to) > now);
    bars.forEach((b, i) => {
      assert.equal(new Date(b.from).getHours() % bar, 0);
      if (i) assert.equal(b.from, bars[i - 1]!.to);
    });
  }
});
