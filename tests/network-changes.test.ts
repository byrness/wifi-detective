import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, beforeEach, describe, test } from "node:test";
import { startServer, type RunningServer } from "../server/app.ts";
import { holdNetwork, watchConnection } from "../server/current-network.ts";
import { importPrivilegedResults } from "../server/jobs/results.ts";
import { currentAddress } from "../server/scanner/discovery.ts";
import { store } from "../server/store.ts";
import type { Finding } from "../shared/types.ts";
import { resetMac } from "./fake-mac.ts";
import { device, network, PRINTER, ROUTER, tempDir, stayed, on } from "./helpers.ts";

const OTHER_ROUTER = "00:00:5e:00:53:99";
const OTHER = "00:00:5e:00:53:03";
let server: RunningServer;
let dir: string;
let home: string;
let away: string;

const scanned = (routerMac: string) => {
  const at = new Date().toISOString();
  const devices = [device({ mac: PRINTER, ip: "192.0.2.2" })];
  const known = Object.fromEntries(devices.map((d) => [d.mac, { ...d, lastIp: d.ip }]));
  store.recordScan(
    stayed,
    { id: `scan-${routerMac}`, networkId: "", startedAt: at, finishedAt: at, durationMs: 1, network: network(), devices, findings: [], resolvedFindings: [], nmapUsed: false, score: 100 },
    known,
    { routerMac, cidr: "192.0.2.0/24", wifiName: null, routerName: "Example" },
  );
  return store.networks.find((n) => n.routerMac === routerMac)!.id;
};
const join = async (routerMac: string) => {
  process.env.FAKE_ROUTER = routerMac;
  await watchConnection();
};
const post = async (route: string) => {
  const r = await fetch(`${server.url}/api/${route}`, { method: "POST" });
  return { status: r.status, error: ((await r.json()) as { error?: string }).error };
};
const rogue = (id: string) => store.view(id)!.lastScan!.findings.filter((f: Finding) => f.id.startsWith("dhcp-rogue"));
const seconds = (after = 0) => Math.floor(Date.now() / 1000) + after;
const result = (file: string, start: number, inside: string) => fs.writeFileSync(path.join(dir, "privileged", file), `<nmaprun start="${start}">${inside}<runstats><finished time="${start + 1}"/></runstats></nmaprun>\n`);
const DHCP = `<prescript><script id="broadcast-dhcp-discover" output="&#xa;  Response 1 of 1: &#xa;    Server Identifier: 192.0.2.66&#xa;"/></prescript>`;

before(async () => {
  resetMac();
  dir = tempDir();
  server = await startServer({ port: 0, accessKey: null, dataDir: dir, distDir: `${dir}/none` });
  away = scanned(OTHER_ROUTER);
  home = scanned(ROUTER);
});
after(() => server.close());
beforeEach(async () => {
  resetMac();
  await join(ROUTER);
});

describe("a check that the Mac stayed on one network", () => {
  test("passes when it did", async () => {
    await (await holdNetwork())();
  });
  test("fails when it's on another at the end, even if the app hasn't noticed", async () => {
    const stayed = await holdNetwork();
    process.env.FAKE_ROUTER = OTHER_ROUTER;
    await assert.rejects(stayed(), /network changed/);
  });
  test("fails when it left and came back", async () => {
    const stayed = await holdNetwork();
    await new Promise((r) => setTimeout(r, 5));
    await join(OTHER_ROUTER);
    await join(ROUTER);
    await assert.rejects(stayed(), /network changed/);
  });
});

describe("a command's result", () => {
  test("counts on the network it was made for", async () => {
    assert.equal((await post("network/dhcp-check")).status, 200);
    result("network.xml", seconds(1), DHCP);
    await importPrivilegedResults();
    assert.equal(rogue(home).length, 1);
    assert.equal(rogue(away).length, 0);
    assert.equal(store.networkCheckRequest, null);
  });

  test("is never used on another network, now or after going back", async () => {
    assert.equal((await post("network/dhcp-check")).status, 200);
    await join(OTHER_ROUTER);
    result("network.xml", seconds(1), DHCP);
    await importPrivilegedResults();
    assert.equal(rogue(away).length, 0);
    await join(ROUTER);
    assert.equal(store.networkCheckRequest, null, "canceled");
  });

  test("is set aside if it's from before the command was made", async () => {
    await join(OTHER_ROUTER);
    assert.equal((await post("network/dhcp-check")).status, 200);
    result("network.xml", seconds(-60), DHCP);
    await importPrivilegedResults();
    assert.equal(rogue(away).length, 0);
    assert.ok(store.networkCheckRequest, "still waiting for its own result");
    assert.ok(!fs.existsSync(path.join(dir, "privileged", "network.xml")));
    store.deletePrivilegedRequest("network");
  });

  test("is refused if a different device answered", async () => {
    const answer = async (mac: string) => {
      store.savePrivilegedRequest(on(home), { mac: PRINTER, ip: "192.0.2.2", command: "x", outputPath: "x", createdAt: new Date().toISOString() });
      result(`${PRINTER.replaceAll(":", "-")}.xml`, seconds(1), `<host><address addr="192.0.2.2" addrtype="ipv4"/><address addr="${mac.toUpperCase()}" addrtype="mac"/></host>`);
      await importPrivilegedResults();
      return store.privilegedResults[PRINTER];
    };
    assert.equal(await answer(OTHER), undefined);
    assert.deepEqual(store.privilegedRequests, {});
    assert.ok(await answer(PRINTER));
  });
});

describe("a device's address", () => {
  test("is the one it has now", async () => {
    process.env.FAKE_ARP = `192.0.2.2=${PRINTER}`;
    assert.equal(await currentAddress(PRINTER, "192.0.2.2", "en0"), "192.0.2.2");
    process.env.FAKE_ARP = `192.0.2.2=${OTHER} 192.0.2.7=${PRINTER}`;
    assert.equal(await currentAddress(PRINTER, "192.0.2.2", "en0"), "192.0.2.7");
  });

  test("another device that took it over is never scanned in its place", async () => {
    process.env.FAKE_ARP = `192.0.2.2=${OTHER}`;
    await assert.rejects(currentAddress(PRINTER, "192.0.2.2", "en0"), /last address/);
    const { status, error } = await post(`devices/${PRINTER}/privileged`);
    assert.equal(status, 400);
    assert.match(error!, /last address/);
    assert.equal((await post(`devices/${PRINTER}/deep-scan`)).status, 202);
    while (server.running()) await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(store.deepResults, {});
  });
});
