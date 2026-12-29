import assert from "node:assert/strict";
import fs from "node:fs";
import { after, beforeEach, test } from "node:test";
import { startServer, type RunningServer } from "../server/app.ts";
import { watchConnection } from "../server/current-network.ts";
import { isTunnel, requireScannable } from "../server/scanner/network.ts";
import { runScan } from "../server/scanner/scan.ts";
import { store } from "../server/store.ts";
import type { Problem } from "../shared/types.ts";
import { pings, resetMac } from "./fake-mac.ts";
import { network, stayed, tempDir } from "./helpers.ts";

const dir = tempDir();
resetMac();
const server: RunningServer = await startServer({ port: 0, accessKey: null, dataDir: dir, distDir: `${dir}/none` });
after(() => server.close());
beforeEach(async () => {
  resetMac();
  await watchConnection();
});

test("a VPN that carries everything stops a scan before it sends or saves anything", async () => {
  process.env.FAKE_VPN = "default";
  await assert.rejects(runScan(() => {}, async () => stayed), /VPN.*Turn the VPN off/);
  assert.equal(store.networks.length, 0);
  assert.equal(fs.readFileSync(pings, "utf8"), "");
});

test("the dashboard hears why", async () => {
  process.env.FAKE_VPN = "default";
  const events = (await fetch(`${server.url}/api/events`)).body!.getReader();
  await fetch(`${server.url}/api/scan`, { method: "POST" });
  let text = "";
  while (!/event: problem\n.*\n/.test(text)) text += new TextDecoder().decode((await events.read()).value);
  await events.cancel();
  const problem = JSON.parse(text.match(/event: problem\ndata: (.*)\n/)![1]!) as Problem;
  assert.equal(problem.kind, "scan");
  assert.match(problem.message, /Turn the VPN off/);
});

test("the connection says a VPN hides the network, and comes back after it", async () => {
  assert.equal(store.connection, "new");
  process.env.FAKE_VPN = "default";
  await watchConnection();
  assert.deepEqual([store.connection, store.currentNetworkId], ["vpn", null]);
  process.env.FAKE_VPN = "";
  await watchConnection();
  assert.equal(store.connection, "new");
});

test("only ordinary networks with room for other devices can be scanned", () => {
  for (const i of ["utun4", "ipsec0", "ppp0"]) assert.ok(isTunnel(i), i);
  for (const i of ["en0", "bridge100", "tap0"]) assert.ok(!isTunnel(i), i);
  requireScannable(network());
  assert.throws(() => requireScannable(network({ cidr: "192.0.2.10/32", netmask: "255.255.255.255" })), /nothing to check/);
});
