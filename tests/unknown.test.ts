import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { analyze } from "../server/scanner/analyze.ts";
import { parsePings, parseRadio, parseSignal, parseSpeedTest } from "../server/scanner/health.ts";
import { findSlowdown } from "../shared/slowdown.ts";
import { roomAnswer } from "../shared/rooms.ts";
import type { Delay, NetworkInfo } from "../shared/types.ts";
import { device, network, wifi } from "./helpers.ts";

/*
 * "We don't know" must never be shown as "it's fine" or "it's dangerous". These try every missing detail and every bad
 * reading, not just the ones that have caused trouble.
 */

describe("a detail macOS didn't give", () => {
  const whole = () =>
    network({
      mac: "00:00:5e:00:53:10",
      publicIp: "203.0.113.5",
      portForwards: [],
      wifi: wifi("WPA3 Personal", { ssid: "Example", phyMode: "802.11ax", channel: "36", noiseDbm: -90, txRate: 800, nearbyNetworks: [{ security: "WPA2 Personal", channel: "1", signalDbm: -80 }] }),
    });
  const alarms = (net: NetworkInfo) =>
    analyze([], net, [device({ isGateway: true, trusted: true })], true)
      .findings.filter((f) => ["critical", "high", "medium"].includes(f.severity))
      .map((f) => f.id);
  /** Where each detail is, such as ["wifi", "security"] */
  const details = (v: unknown, at: string[] = []): string[][] =>
    v && typeof v === "object" ? Object.entries(v).flatMap(([k, x]) => [[...at, k], ...details(x, [...at, k])]) : [];
  const without = (at: string[], value: null | "") => {
    const net = whole();
    let parent = net as unknown as Record<string, unknown>;
    for (const k of at.slice(0, -1)) parent = parent[k] as Record<string, unknown>;
    parent[at.at(-1)!] = value;
    return net;
  };
  // The types say these are always there, and that's checked when they're read
  const REQUIRED = new Set(["interface", "ip", "netmask", "cidr", "dnsServers", "dnsServers.0", "wifi.nearbyNetworks", "wifi.nearbyNetworks.0"]);

  test("nothing is wrong with the whole one", () => assert.deepEqual(alarms(whole()), []));

  for (const at of details(whole()).filter((d) => !REQUIRED.has(d.join("."))))
    test(`${at.join(".")} raises no alarm`, () => {
      assert.deepEqual(alarms(without(at, null)), []);
      if (typeof at.reduce<unknown>((v, k) => (v as Record<string, unknown>)[k], whole()) === "string") assert.deepEqual(alarms(without(at, "")), []);
    });
});

test("a connection is only called good if every reading was", () => {
  const good: Delay = { ms: 5, lostPct: 0 };
  const bad: Delay[] = [{ ms: 20, lostPct: 40 }, { ms: 400, lostPct: 0 }, { ms: null, lostPct: 100 }];
  const fine = { router: good, internet: { ms: 20, lostPct: 0 } };
  for (const internet of bad)
    for (const router of [good, ...bad, null])
      for (const readings of [{ quiet: { router, internet }, busy: null }, { quiet: fine, busy: { router, internet } }, { quiet: { router, internet }, busy: fine }])
        assert.notEqual(findSlowdown({ ...readings, signalDbm: -50, line: null }).tone, "good", JSON.stringify(readings));
});

test("a room is only called good if its signal and every reading were", () => {
  const good: Delay = { ms: 5, lostPct: 0 };
  const bad: Delay[] = [{ ms: 20, lostPct: 40 }, { ms: 400, lostPct: 0 }, { ms: null, lostPct: 100 }];
  const answer = (signalDbm: number, router: Delay | null, internet: Delay) => roomAnswer({ signalDbm, band: null, quiet: { router, internet } }).tone;
  for (const internet of bad) for (const router of [good, ...bad, null]) assert.notEqual(answer(-45, router, internet), "good", JSON.stringify({ router, internet }));
  assert.notEqual(answer(-70, good, good), "good");
  assert.equal(answer(-80, good, good), "bad");
  assert.equal(answer(-60, good, good), "good");
});

describe("a command that said nothing useful", () => {
  for (const out of ["", "\n", "command failed", "{", "{}", "null"])
    test(JSON.stringify(out), () => {
      assert.equal(parseSignal(out), null);
      assert.equal(parseRadio(out), null);
      assert.throws(() => parseSpeedTest(out));
      assert.deepEqual(parsePings(out, 10), { ms: null, lostPct: 100 });
    });
});
