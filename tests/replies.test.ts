import assert from "node:assert/strict";
import { test } from "node:test";
import { estimateLinks, judge } from "../server/scanner/replies.ts";
import { linkText } from "../shared/signal.ts";
import type { Delay } from "../shared/types.ts";

const [ROUTER, TV, PHONE, PLUG] = ["192.0.2.1", "192.0.2.20", "192.0.2.21", "192.0.2.22"] as const;
const measure = (replies: Record<string, Delay>) => async (ip: string) => replies[ip]!;

test("lost replies make a connection poor, and slow ones only fair", () => {
  const strength = (ms: number | null, lostPct: number) => judge({ ms, lostPct })?.strength;
  assert.equal(strength(5, 0), "strong");
  assert.equal(strength(5, 5), "strong", "one stray lost reply is normal");
  assert.equal(strength(5, 10), "fair");
  assert.equal(strength(900, 0), "fair", "a napping phone isn't a poor connection");
  assert.equal(strength(5, 20), "weak");
});

test("a device that's silent, or nearly, isn't judged", () => {
  assert.equal(judge({ ms: null, lostPct: 100 }), null);
  assert.equal(judge({ ms: 5, lostPct: 75 }), null);
});

test("an estimate says what it's based on, and never claims to know Wi-Fi from a cable", () => {
  assert.deepEqual([{ ms: 0.4, lostPct: 0 }, { ms: 41.3, lostPct: 0 }, { ms: 9, lostPct: 25 }].map((d) => linkText(judge(d)!)), ["replies in under 1 ms", "replies in 41 ms", "25% of replies lost"]);
  assert.equal(judge({ ms: 5, lostPct: 0 })!.estimated, true);
});

test("devices are listed by address, without the router or any that can't be judged", async () => {
  const links = await estimateLinks([ROUTER, TV, PHONE, PLUG], ROUTER, measure({ [ROUTER]: { ms: 4, lostPct: 5 }, [TV]: { ms: 6, lostPct: 0 }, [PHONE]: { ms: null, lostPct: 100 }, [PLUG]: { ms: 9, lostPct: 30 } }));
  assert.deepEqual([...links!].map(([ip, l]) => [ip, l.strength]), [[TV, "strong"], [PLUG, "weak"]]);
});

test("nothing is judged when this Mac's own link to the router is unsteady", async () => {
  for (const router of [{ ms: 4, lostPct: 10 }, { ms: null, lostPct: 100 }]) assert.equal(await estimateLinks([TV], ROUTER, measure({ [ROUTER]: router, [TV]: { ms: 6, lostPct: 40 } })), null);
});
