import assert from "node:assert/strict";
import { after, describe, test } from "node:test";
import { closeDb, getDb, setDataDir } from "../server/db.ts";
import { analyze } from "../server/scanner/analyze.ts";
import { parsePings, parseSignal, parseSpeedTest } from "../server/scanner/health.ts";
import { signalDue, usageDue } from "../server/schedule.ts";
import { store, type NetworkIdentity } from "../server/store.ts";
import { findSlowdown, lineText, portsText } from "../shared/slowdown.ts";
import type { Delay, LineCheck } from "../shared/types.ts";
import { finding, network, ROUTER, tempDir, wifi, stayed, on } from "./helpers.ts";

setDataDir(tempDir());
after(closeDb);
store.init();

const HOME: NetworkIdentity = { routerMac: ROUTER, cidr: "192.0.2.0/24", wifiName: null, routerName: "Example" };
const OTHER: NetworkIdentity = { routerMac: "00:00:5e:00:53:11", cidr: "198.51.100.0/24", wifiName: null, routerName: "Other" };
const MINUTE = 60_000;
// The middle of a 10-minute step a few hours ago, so readings a minute apart land in the same one
const base = Math.floor(Date.now() / (10 * MINUTE)) * 10 * MINUTE - 180 * MINUTE;
const at = (minutes: number) => new Date(base + minutes * MINUTE).toISOString();

let n = 0;
function scan(identity: NetworkIdentity, when: string, signalDbm: number | null, findings = [finding("low")]) {
  const net = network({ cidr: identity.cidr, wifi: signalDbm === null ? null : wifi("WPA3 Personal", { signalDbm }) });
  store.recordScan(stayed, { id: `scan-${++n}`, networkId: "", startedAt: when, finishedAt: when, durationMs: 1, network: net, devices: [], findings, resolvedFindings: [], nmapUsed: false, score: 98 }, {}, identity);
  return store.networks.find((x) => x.routerMac === identity.routerMac)!.id;
}

describe("reading macOS's answers", () => {
  test("no Wi-Fi is no reading, not a signal of 0", () => {
    assert.equal(parseSignal("-61\n"), -61);
    for (const none of ["0\n", "", "\n", "undefined"]) assert.equal(parseSignal(none), null);
  });

  test("a speed test is converted to everyday units", () => {
    const out = { dl_throughput: 250_000_000, ul_throughput: 20_000_000, base_rtt: 18.5, responsiveness: 600, dl_bytes_transferred: 400_000_000, ul_bytes_transferred: 30_000_000 };
    assert.deepEqual(parseSpeedTest(JSON.stringify(out)), { downMbps: 250, upMbps: 20, idleMs: 18.5, busyMs: 100, bytesUsed: 430_000_000 });
    assert.deepEqual(parseSpeedTest('{"dl_throughput":1000000,"ul_throughput":1000000}'), { downMbps: 1, upMbps: 1, idleMs: null, busyMs: null, bytesUsed: null });
  });

  test("a test that failed is never a result", () => {
    for (const bad of ["", "not json", "null", "{}", '{"error_code":-1009}', '{"dl_throughput":5000000}', '{"dl_throughput":0,"ul_throughput":0}'])
      assert.throws(() => parseSpeedTest(bad), /didn’t finish/, bad);
  });
});

test("signal history", async (t) => {
  const home = scan(HOME, at(0), -50);
  const other = scan(OTHER, at(1), -80);

  await t.test("includes what past scans measured, for that network only", () => {
    assert.deepEqual(store.health(home, 24)!.signal, [{ at: at(0), average: -50, low: -50, high: -50 }]);
    assert.deepEqual(store.health(other, 24)!.latestSignal, { at: at(1), dbm: -80 });
  });

  await t.test("groups readings, and leaves out times with none", () => {
    store.saveSignal(on(home), at(2), -60);
    store.saveSignal(on(home), at(4), -70);
    store.saveSignal(on(home), at(60), -40);
    const h = store.health(home, 24)!;
    assert.deepEqual(h.signal, [
      { at: at(0), average: -60, low: -70, high: -50 },
      { at: at(60), average: -40, low: -40, high: -40 },
    ]);
    assert.deepEqual(h.latestSignal, { at: at(60), dbm: -40 });
  });

  await t.test("a scan over a cable adds no reading", () => {
    scan(HOME, at(90), null);
    assert.equal(store.health(home, 24)!.signal.length, 2);
  });

  await t.test("older readings show in longer ranges, and go after 30 days", () => {
    const daysAgo = (d: number) => new Date(Date.now() - d * 1440 * MINUTE).toISOString();
    store.saveSignal(on(home), daysAgo(3), -55);
    assert.equal(store.health(home, 24)!.signal.length, 2);
    assert.equal(store.health(home, 168)!.signal[0]!.average, -55);
    store.saveSignal(on(home), daysAgo(31), -55);
    assert.equal(getDb().prepare("SELECT COUNT(*) AS n FROM signal_readings WHERE at < ?").get(daysAgo(30))!.n, 0);
  });

  await t.test("speed tests are listed latest first, and deleting a network deletes its health", () => {
    const speed = { downMbps: 100, upMbps: 10, idleMs: 20, busyMs: null, bytesUsed: null, signalDbm: -50 };
    store.saveSpeedTest(on(home), { ...speed, at: at(5) });
    store.saveSpeedTest(on(home), { ...speed, at: at(9), downMbps: 90 });
    assert.deepEqual(store.health(home, 24)!.speedTests.map((s) => s.downMbps), [90, 100]);
    assert.equal(store.health(other, 24)!.speedTests.length, 0);
    const check = { at: at(9), quiet: { router: { ms: 4, lostPct: 0 }, internet: { ms: 15, lostPct: 0 } }, busy: null, signalDbm: null, line: null };
    store.saveConnectionCheck(on(home), check);
    assert.deepEqual(store.health(home, 24)!.checks, [check]);
    const withLine = { ...check, line: { provider: "Example Fiber", router: "EX-3000", up: true, newErrors: 3 } };
    store.saveConnectionCheck(on(home), withLine);
    assert.deepEqual(store.health(home, 24)!.checks, [withLine]);
    assert.equal(store.usage(home, 24), null);
    assert.equal(store.hasUsage(home), false);
    const ago = (min: number) => new Date(Date.now() - min * MINUTE).toISOString();
    const total = (min: number, received: number) => ({ at: ago(min), router: "EX-3000", startedAt: ago(9999), received, sent: received / 10 });
    store.saveUsage(on(home), total(33 * 1440, 1));
    store.saveUsage(on(home), total(60, 1000));
    store.saveUsage(on(home), total(0, 5000));
    assert.equal(getDb().prepare("SELECT COUNT(*) AS n FROM usage_readings").get()!.n, 2, "old ones go");
    assert.ok(store.hasUsage(home));
    const used = store.usage(home, 24)!.bars;
    assert.ok(Math.abs(used.reduce((n, b) => n + b.received, 0) - 4000) <= 1);
    assert.equal(store.usage(other, 24), null);
    store.forgetNetwork(home);
    assert.equal(store.health(home, 24), null);
    for (const table of ["signal_readings", "speed_tests", "connection_checks", "usage_readings"]) assert.equal(getDb().prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()!.n, 0, table);
  });
});

test("data totals are read as often as chosen", () => {
  assert.equal(store.settings.usageMinutes, 60);
  store.updateSettings({ usageMinutes: 360 });
  assert.equal(store.settings.usageMinutes, 360);
  const now = Date.now();
  const due = (minutes: 0 | 15 | 60 | 1440, ago: number, failed = false, known = true) => usageDue({ minutes, checkedAt: now - ago * MINUTE, failed, known, now });
  assert.ok(usageDue({ minutes: 1440, checkedAt: 0, failed: false, known: false, now }), "straight away after joining a network");
  assert.ok(!usageDue({ minutes: 0, checkedAt: 0, failed: false, known: true, now }), "never when it's off");
  assert.ok(due(60, 59.9) && !due(60, 58) && due(15, 58));
  assert.ok(due(60, 5, true) && !due(60, 3, true), "soon after one that failed");
  assert.ok(!due(15, 1400, true, false) && due(15, 1440, true, false), "but only daily if no router has ever said");
});

test("the signal is checked as often as chosen", () => {
  assert.equal(store.settings.signalMinutes, 1);
  store.updateSettings({ signalMinutes: 15 });
  assert.equal(store.settings.signalMinutes, 15);

  const now = Date.now();
  const due = (minutes: 0 | 1 | 5 | 15, ago: number) => signalDue({ minutes, checkedAt: now - ago * MINUTE, now });
  assert.ok(signalDue({ minutes: 15, checkedAt: 0, now }), "straight away after starting");
  assert.ok(!signalDue({ minutes: 0, checkedAt: 0, now }), "never when it's off");
  assert.ok(due(1, 0.99) && due(5, 4.99) && due(15, 14.99), "a tick that comes slightly early still counts");
  assert.ok(!due(5, 4) && !due(15, 14));
});

test("a weak signal isn't a finding, and ones saved by older versions don't show as fixed", () => {
  const net = network({ wifi: wifi("WPA3 Personal", { signalDbm: -85 }) });
  assert.deepEqual(analyze([], net, [], true).findings, []);
  const weak = finding("info", { id: "wifi:weak-signal", category: "wifi" });
  scan(HOME, at(100), -85, [weak]);
  assert.deepEqual(store.lastScan!.findings, []);
  scan(HOME, at(110), -85, []);
  assert.deepEqual(store.lastScan!.resolvedFindings, []);
});

test("reply times use the middle reply, and count the lost ones", () => {
  const line = (seq: number, ms: number, extra = "") => `64 bytes from 192.0.2.1: icmp_seq=${seq} ttl=64 time=${ms} ms${extra}\n`;
  const out = line(0, 4) + line(1, 5) + line(1, 90, " (DUP!)") + line(2, 300);
  assert.deepEqual(parsePings(out + "round-trip min/avg/max/stddev = 4/103/300/1 ms", 4), { ms: 5, lostPct: 25 });
  assert.deepEqual(parsePings("", 4), { ms: null, lostPct: 100 });
});

describe("where the slowdown is", () => {
  const d = (ms: number | null, lostPct = ms === null ? 100 : 0): Delay => ({ ms, lostPct });
  const title = (quiet: [Delay | null, Delay], busy?: [Delay | null, Delay], signalDbm: number | null = -55, line: LineCheck | null = null) =>
    findSlowdown({ quiet: { router: quiet[0], internet: quiet[1] }, busy: busy ? { router: busy[0], internet: busy[1] } : null, signalDbm, line }).title;

  test("quick replies from both are fine, and one lost reply isn't a problem", () => {
    assert.equal(title([d(4), d(15)]), "No slowdown found");
    assert.equal(title([d(4, 4), d(15, 4)], [d(12), d(40)]), "No slowdown found");
  });
  test("a slow or lossy router points to the Wi-Fi, or the cable", () => {
    assert.equal(title([d(60), d(75)]), "Likely your Wi-Fi");
    assert.equal(title([d(5, 20), d(15, 20)]), "Likely your Wi-Fi");
    assert.equal(title([d(60), d(75)], undefined, null), "Likely your connection to the router");
  });
  test("a quick router and slow or lossy internet points past the router", () => {
    assert.equal(title([d(4), d(180)]), "Likely past your router");
    assert.equal(title([d(4), d(15, 20)]), "Likely past your router");
  });
  test("errors on the provider's line explain a problem past the router, and nothing else", () => {
    const line = (newErrors: number | null, up: boolean | null = true): LineCheck => ({ provider: "Example Fiber", router: "EX-3000", up, newErrors });
    const slow = [d(4), d(180)] as [Delay, Delay];
    const errors = line(500);
    assert.equal(title(slow, undefined, -55, errors), "Likely your Example Fiber line");
    assert.equal(title([d(4), d(15)], [d(10), d(200)], -55, errors), "Likely your Example Fiber line");
    for (const l of [line(0), line(2), line(null), line(null, null)]) assert.equal(title(slow, undefined, -55, l), "Likely past your router");
    assert.equal(title([d(60), d(75)], undefined, -55, errors), "Likely your Wi-Fi");
    assert.equal(title([d(4), d(15)], undefined, -55, errors), "No slowdown found");
  });
  test("a line that's down is only the answer when nothing gets through", () => {
    const down: LineCheck = { provider: "Example Fiber", router: "EX-3000", up: false, newErrors: null };
    assert.equal(title([d(4), d(null)], undefined, -55, down), "Your Example Fiber line is down");
    assert.equal(title([null, d(null)], undefined, -55, down), "Your Example Fiber line is down");
    assert.equal(title([d(4), d(15)], undefined, -55, down), "No slowdown found");
    assert.equal(title([d(4), d(null)], undefined, -55, { ...down, up: true, newErrors: 0 }), "The internet isn’t replying");
  });
  test("the line is described plainly", () => {
    const text = (up: boolean | null, newErrors: number | null) => lineText({ provider: "Example Fiber", router: "EX-3000", up, newErrors });
    assert.deepEqual([text(true, 0), text(true, 1), text(true, 1200), text(true, null), text(false, 5), text(null, null)], ["Up, no new errors", "Up, 1 new error", "Up, 1,200 new errors", "Up", "Down", "Couldn’t be read"]);
  });
  test("a router that doesn't know its provider still makes sense", () => {
    const down: LineCheck = { provider: null, router: "EX-3000", up: false, newErrors: null, ports: [{ name: "Internet 1", state: "offline" }, { name: "Internet 2", state: "unplugged" }] };
    const answer = findSlowdown({ quiet: { router: d(4), internet: d(null) }, busy: null, signalDbm: -55, line: down });
    assert.equal(answer.title, "Your internet line is down");
    assert.match(answer.text, /no connection to your provider\..*contact your provider\.$/);
    assert.equal(portsText(down), "Internet 1 has a cable but no internet. Internet 2 has nothing plugged in.");
    assert.equal(portsText({ ...down, ports: undefined }), "");
  });
  test("a speed test shows which part slows down when busy", () => {
    assert.equal(title([d(4), d(15)], [d(150), d(170)]), "Likely your Wi-Fi, when it’s busy");
    assert.equal(title([d(4), d(15)], [d(10), d(200)]), "Likely past your router, when it’s busy");
  });
  test("a router that puts its own replies last isn't blamed for it", () => {
    assert.equal(title([d(60, 20), d(15)]), "No slowdown found");
    assert.equal(title([d(4), d(15)], [d(300, 30), d(40)]), "No slowdown found");
    assert.equal(title([d(4), d(13)], [d(144, 21), d(107, 21)]), "Likely your Wi-Fi, when it’s busy", "both slowed together");
  });
  test("losing replies when busy is never called fine", () => {
    assert.equal(title([d(4), d(15)], [d(10), d(60, 40)]), "Likely past your router, when it’s busy");
    assert.equal(title([d(4), d(15)], [d(10), d(null)]), "Likely past your router, when it’s busy");
    assert.equal(title([d(4), d(15)], [d(20, 40), d(60, 40)]), "Likely your Wi-Fi, when it’s busy");
    const unknown = "It slows down when it’s busy, but couldn’t tell where";
    assert.equal(title([d(4), d(15)], [d(null), d(400)]), unknown);
    assert.equal(title([d(4), d(15)], [d(null), d(null)]), unknown);
    assert.equal(title([null, d(15)], [null, d(500)]), unknown);
    assert.equal(title([null, d(15)], [null, d(40)]), "Your connection is replying quickly");
  });
  test("a slowdown spread over both parts goes to the larger one", () => {
    assert.equal(title([d(4), d(15)], [d(74), d(125)]), "Likely your Wi-Fi, when it’s busy");
    assert.equal(title([d(4), d(15)], [d(44), d(125)]), "Likely past your router, when it’s busy");
  });
  test("no replies are never called fine, or blamed on the wrong thing", () => {
    assert.equal(title([d(4), d(null)]), "The internet isn’t replying");
    assert.equal(title([d(null), d(null)]), "Nothing replied");
    assert.equal(title([d(4), d(null)], [d(4), d(null)]), "Couldn’t tell on this network", "the speed test worked, so it isn't an outage");
    assert.equal(title([d(null), d(15)]), "Your connection is replying quickly");
    assert.equal(title([null, d(300)]), "It’s slow, but couldn’t tell where");
  });
});
