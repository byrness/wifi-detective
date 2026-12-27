import assert from "node:assert/strict";
import { after, describe, test } from "node:test";
import { closeDb, setDataDir } from "../server/db.ts";
import { buildReport } from "../server/report.ts";
import { describeNews, scanDue } from "../server/schedule.ts";
import { analyze } from "../server/scanner/analyze.ts";
import { store, type NetworkIdentity } from "../server/store.ts";
import type { DeepScanResult, Device, NetworkInfo } from "../shared/types.ts";
import { device, finding, network, ports, PRINTER, ROUTER, tempDir, stayed, on } from "./helpers.ts";

setDataDir(tempDir());
after(closeDb);
store.init();

const HOME: NetworkIdentity = { routerMac: ROUTER, cidr: "192.0.2.0/24", wifiName: null, routerName: null };
const GUEST = "a2:00:5e:00:53:09";
const hour = 3_600_000;
const start = Date.now() - 200 * hour;
const at = (n: number) => new Date(start + n * hour).toISOString();
let n = 0;

const router = () => device({ mac: ROUTER, ip: "192.0.2.1", isGateway: true, hostname: "router.example", trusted: true });
const printer = (...open: number[]) => device({ openPorts: ports(...open) });
const guest = () => device({ mac: GUEST, ip: "192.0.2.77", hostname: "Alex-laptop", randomizedMac: true });

/** Saves a scan the way runScan does, `hours` after the last one. */
function scan(devices: Device[], { hours = 1, net = {} as Partial<NetworkInfo>, nmapUsed = false } = {}) {
  n += hours;
  const known = store.knownOn(HOME);
  const seen = devices.map((d) => {
    const k = known[d.mac];
    return { ...d, trusted: k?.trusted ?? d.trusted, nickname: k?.nickname ?? null, firstSeen: k?.seenHere ? k.firstSeen : at(n), lastSeen: at(n), isNew: !k?.seenHere || k.review === "needed", kind: k?.kind ?? d.kind, autoKind: d.kind };
  });
  const info = network(net);
  store.recordScan(
    stayed,
    { id: `s-${n}`, networkId: "", startedAt: at(n - 0.01), finishedAt: at(n), durationMs: 1, network: info, devices: seen, resolvedFindings: [], nmapUsed, ...analyze([], info, seen, store.hasPriorScanOn(HOME)) },
    Object.fromEntries(seen.map((d) => [d.mac, { mac: d.mac, firstSeen: d.firstSeen, lastSeen: at(n), lastIp: d.ip, trusted: d.trusted, nickname: d.nickname }])),
    HOME,
  );
  return store.lastScan!;
}
const ids = (list: { id: string }[]) => list.map((f) => f.id);
const isNew = `device-new:${GUEST}`;

test("new devices, accepted findings and deep scans, in one story", async (t) => {
  const home = () => store.currentNetworkId!;
  const telnet = `port:${PRINTER}:23`;

  await t.test("devices there from the start aren't flagged", () => {
    assert.deepEqual(ids(scan([router(), printer()]).findings), []);
    assert.deepEqual(ids(scan([router(), printer()]).findings), []);
  });

  await t.test("a new device stays flagged scan after scan, but is only news once", () => {
    let s = scan([router(), printer(), guest()]);
    assert.deepEqual(ids(s.findings), [isNew]);
    assert.deepEqual(ids(store.news(home())), [isNew]);
    s = scan([router(), printer(), guest()]);
    assert.deepEqual(ids(s.findings), [isNew]);
    assert.ok(s.devices.find((d) => d.mac === GUEST)!.isNew);
    assert.deepEqual([s.resolvedFindings, store.news(home())], [[], []]);
  });

  await t.test("it stays flagged after it leaves, and isn't news when it returns", () => {
    let s = scan([router(), printer()]);
    assert.deepEqual(ids(s.findings), [isNew]);
    assert.match(s.findings[0]!.detail, /may have left/);
    assert.deepEqual(s.resolvedFindings, []);
    assert.deepEqual(s.offlineDevices.map((d) => [d.mac, d.offline, d.isNew]), [[GUEST, true, true]]);
    s = scan([router(), printer(), guest()]);
    assert.deepEqual([ids(s.findings), store.news(home())], [[isNew], []]);
  });

  await t.test("reviewing it clears the flag for good, without trusting it", () => {
    assert.ok(store.updateDevice(GUEST, { reviewed: true }));
    assert.deepEqual([store.lastScan!.findings, store.lastScan!.score], [[], 100]);
    const s = scan([router(), printer(), guest()]);
    assert.deepEqual([s.findings, s.resolvedFindings], [[], []]);
    const d = s.devices.find((x) => x.mac === GUEST)!;
    assert.deepEqual([d.isNew, d.trusted], [false, false]);
  });

  await t.test("an accepted finding stops counting, in the history too", () => {
    assert.equal(scan([router(), printer(23)]).score, 85);
    assert.ok(store.acceptFinding(home(), telnet, "Only way to manage it"));
    let s = store.lastScan!;
    assert.deepEqual([ids(s.findings), ids(s.acceptedFindings), s.score], [[], [telnet], 100]);
    assert.equal(s.acceptedFindings[0]!.accepted!.note, "Only way to manage it");
    s = scan([router(), printer(23)]);
    assert.deepEqual([ids(s.acceptedFindings), s.score, store.history.at(-1)!.score], [[telnet], 100, 100]);
    assert.ok(store.unacceptFinding(home(), telnet));
    assert.deepEqual([store.lastScan!.score, store.history.at(-1)!.score], [85, 85]);
    assert.ok(!store.acceptFinding(home(), "no-such-finding", null));
  });

  await t.test("an accepted finding counts again when the facts behind it change", () => {
    const dns = (server: string) => ({ net: { dnsServers: [server] } });
    scan([router(), printer()], dns("10.0.0.53"));
    store.acceptFinding(home(), "network:dns-local", null);
    assert.deepEqual(ids(scan([router(), printer()], dns("10.0.0.53")).findings), []);
    const s = scan([router(), printer()], dns("10.0.0.66"));
    assert.deepEqual(s.findings.map((f) => [f.id, f.changedSinceAccepted]), [["network:dns-local", true]]);
  });

  const deep = (when: string, findings: DeepScanResult["findings"]): DeepScanResult => ({
    mac: PRINTER, ip: "192.0.2.2", startedAt: when, finishedAt: when, durationMs: 1, osGuess: "", openTcp: [], udp: [], names: [], insights: [], findings,
    ping: { sent: 0, received: 0, lossPct: 0, minMs: null, avgMs: null, maxMs: null, jitterMs: null, ttl: null, duplicates: 0 },
  });

  await t.test("deep scan findings count until a network scan shows otherwise", () => {
    scan([router(), printer(21)]);
    const adb = finding("high", { id: `deep-adb-${PRINTER}`, deviceMac: PRINTER });
    const ftp = finding("high", { id: `deep-ftpanon-${PRINTER}-21`, deviceMac: PRINTER });
    const snmp = finding("medium", { id: `snmp-public:${PRINTER}`, deviceMac: PRINTER });
    n += 0.5;
    store.saveDeepResult(on(store.currentNetworkId!), deep(at(n), [adb, ftp, snmp]));
    let s = store.lastScan!;
    assert.deepEqual(new Set(ids(s.findings)), new Set([adb.id, ftp.id, snmp.id, `port:${PRINTER}:21`]));
    assert.equal(s.findings[0]!.from!.scan, "deep");
    assert.equal(s.score, 100 - 15 - 15 - 7 - 7);
    // The network scan checks SNMP and FTP itself, but can't see port 5555
    s = scan([router(), printer(21)]);
    assert.deepEqual(new Set(ids(s.findings)), new Set([adb.id, ftp.id, `port:${PRINTER}:21`]));
    s = scan([router(), printer()]);
    assert.deepEqual(ids(s.findings), [adb.id]);
  });

  await t.test("an old deep scan stops counting", () => {
    store.saveDeepResult(on(store.currentNetworkId!), deep(at(n + 0.1), []));
    assert.deepEqual(store.lastScan!.findings, []);
    const longAgo = new Date(Date.now() - 31 * 24 * hour).toISOString();
    store.saveDeepResult(on(store.currentNetworkId!), { ...deep(longAgo, [finding("high", { id: `deep-adb-${ROUTER}`, deviceMac: ROUTER })]), mac: ROUTER });
    assert.deepEqual(store.lastScan!.findings, []);
  });

  await t.test("your own type and note last, and the detected type is kept", () => {
    scan([router(), device({ kind: "camera" })]);
    assert.deepEqual(ids(store.lastScan!.findings), [`device-camera:${PRINTER}`]);
    store.updateDevice(PRINTER, { kind: "printer", note: " In the hall " });
    let d = store.lastScan!.devices.find((x) => x.mac === PRINTER)!;
    assert.deepEqual([d.kind, d.autoKind, d.note, store.lastScan!.findings], ["printer", "camera", "In the hall", []]);
    d = scan([router(), device({ kind: "camera" })]).devices.find((x) => x.mac === PRINTER)!;
    assert.deepEqual([d.kind, d.autoKind], ["printer", "camera"]);
    store.updateDevice(PRINTER, { kind: null });
    assert.equal(store.lastScan!.devices.find((x) => x.mac === PRINTER)!.kind, "camera");
  });

  await t.test("the timeline shows when a device answered and what changed", () => {
    scan([router(), { ...guest(), openPorts: ports(22) }], { hours: 72 });
    const line = store.timeline(home(), GUEST)!;
    assert.match(line.events.at(-1)!.text, /^First seen/);
    assert.match(line.events.map((e) => e.text).join("; "), /Opened example \(port 22\).*Answered again after 3 days away/);
    assert.equal(line.scans[0]!.seen, true);
    assert.ok(line.scans.some((x) => !x.seen));
    assert.equal(store.timeline(home(), "00:00:5e:00:53:99"), null);
  });

  await t.test("a private report names nobody", () => {
    store.updateDevice(PRINTER, { nickname: "Robin's camera", note: "Behind Robin's desk" });
    store.updateDevice(GUEST, { nickname: "Al" });
    const net = { publicIp: "203.0.113.9", portForwards: [{ protocol: "TCP" as const, externalPort: 8080, ip: "192.0.2.77", internalPort: 445, enabled: true, description: "Alex game" }] };
    scan([router(), device({ kind: "camera", openPorts: ports(23), snmp: "Hall, call Robin", ipv6: ["2001:db8::5"] }), guest()], { net });
    store.renameNetwork(home(), "Robin's house");
    store.acceptFinding(home(), telnet, "Robin needs it");
    const make = (hidden: boolean) => buildReport(store.view(home())!, store.networks[0]!, hidden)!;
    const [full, hidden] = [make(false), make(true)];
    for (const secret of ["Robin", "203.0.113.9", PRINTER, "192.0.2.", "2001:db8", "Alex", ">Al<", "for Al"]) {
      assert.ok(!hidden.includes(secret), `the private report has ${secret}`);
    }
    for (const text of ["Robin&#39;s house", "203.0.113.9", "192.0.2.77", "Alex game"]) assert.ok(full.includes(text), `the full report is missing ${text}`);
    assert.match(hidden, /Telnet is open on Camera 1/);
    assert.match(hidden, /opens a port to the internet for/);
  });

  await t.test("a report escapes what devices call themselves", () => {
    store.updateDevice(PRINTER, { nickname: "<img src=x>" });
    assert.ok(!buildReport(store.view(home())!, store.networks[0]!, false)!.includes("<img"));
  });
});

describe("automatic scans", () => {
  const now = Date.parse("2026-03-01T12:00:00Z");
  const due = (hours: 0 | 1 | 6 | 24, scanned: number, attempted = 1000) => scanDue({ hours, scannedAt: now - scanned * hour, attemptedAt: now - attempted * hour, now });
  test("run when it's time, and only if turned on", () => {
    assert.deepEqual([due(0, 100), due(1, 0.5), due(1, 1), due(24, 23), due(24, 25)], [false, false, true, false, true]);
  });
  test("wait before trying again after a failure", () => assert.deepEqual([due(1, 5, 0.1), due(1, 5, 0.6)], [false, true]));
});

describe("notifications", () => {
  test("say what's new", () => {
    assert.equal(describeNews([], "Home"), null);
    assert.deepEqual(describeNews([finding("high", { title: "A", recommendation: "Do it." })], "Home"), { title: "A", body: "On Home. Do it." });
    const many = describeNews(["A", "B", "C", "D"].map((title) => finding("high", { title })), "Home")!;
    assert.deepEqual([many.title, many.body], ["4 new findings on Home", "A\nB\nC\nand 1 more"]);
  });
});
