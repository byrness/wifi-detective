import assert from "node:assert/strict";
import { after, test } from "node:test";
import { closeDb, setDataDir } from "../server/db.ts";
import { analyze } from "../server/scanner/analyze.ts";
import { store } from "../server/store.ts";
import type { Device } from "../shared/types.ts";
import { device, network, ports, PRINTER, ROUTER, tempDir, stayed } from "./helpers.ts";

setDataDir(tempDir());
after(closeDb);
store.init();

const hour = 3_600_000;
const start = Date.now() - 10 * hour;
const at = (n: number) => new Date(start + n * hour).toISOString();

function record(n: number, devices: Device[]) {
  const net = network();
  const result = { id: `scan-${n}`, networkId: "", startedAt: at(n), finishedAt: at(n), durationMs: 1, network: net, devices, resolvedFindings: [], nmapUsed: false, ...analyze([], net, devices, n > 0) };
  const known = Object.fromEntries(devices.map((d) => [d.mac, { mac: d.mac, firstSeen: at(n), lastSeen: at(n), lastIp: d.ip, trusted: false, nickname: null }]));
  store.recordScan(stayed, result, known, { routerMac: ROUTER, cidr: net.cidr, wifiName: null, routerName: null });
  return store.lastScan!;
}

// One story, in order: each step builds on the scans before it
test("findings are tracked from scan to scan", async (t) => {
  const telnet = `port:${PRINTER}:23`;

  await t.test("the first scan has nothing to compare with", () => {
    const s = record(0, [device({ openPorts: ports(23) })]);
    assert.deepEqual(s.findings.map((f) => [f.id, f.isNew, f.firstSeenAt]), [[telnet, false, at(0)]]);
    assert.equal(s.score, 85);
    assert.equal(s.devices[0]!.riskScore, 15);
  });

  await t.test("an ongoing issue keeps its start date, and a new one is marked", () => {
    const s = record(1, [device({ openPorts: ports(23, 21) })]);
    assert.deepEqual(s.findings.map((f) => [f.id, f.isNew, f.firstSeenAt]), [[telnet, false, at(0)], [`port:${PRINTER}:21`, true, at(1)]]);
    assert.equal(s.score, 78);
  });

  await t.test("a fixed issue is listed as resolved and stops counting", () => {
    const s = record(2, [device({ openPorts: ports(21), isNew: true })]);
    assert.deepEqual(s.resolvedFindings.map((f) => f.id), [telnet]);
    assert.equal(s.score, 86); // FTP and the new device
  });

  await t.test("trusting a device clears its new-device warning but not its open port", () => {
    store.updateDevice(PRINTER, { trusted: true, nickname: "Example printer" });
    const s = store.lastScan!;
    assert.deepEqual(s.findings.map((f) => f.id), [`port:${PRINTER}:21`]);
    assert.equal(s.score, 93);
    assert.equal(s.devices[0]!.nickname, "Example printer");
  });

  await t.test("a later scan keeps the name and trust you set", () => {
    const d = record(3, [device()]).devices[0]!;
    assert.deepEqual([d.trusted, d.nickname], [true, "Example printer"]);
  });
});
