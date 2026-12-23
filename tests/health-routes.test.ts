import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, beforeEach, describe, test } from "node:test";
import { startServer, type RunningServer } from "../server/app.ts";
import { store } from "../server/store.ts";
import type { NetworkHealth } from "../shared/types.ts";
import { network, ROUTER, tempDir } from "./helpers.ts";

// Stand-ins for the macOS commands, so this never touches a real network. Nothing else is on the PATH but /bin.
const bin = tempDir();
const pings = path.join(bin, "pings.txt");
const COMMANDS = {
  route: `echo "gateway: 192.0.2.1"; echo "interface: en0"`,
  arp: `echo "? (192.0.2.1) at $FAKE_ROUTER on en0 ifscope [ethernet]"`,
  scutil: "cat > /dev/null",
  osascript: "echo -55",
  networkQuality: `sleep 3.5; [ -n "$FAKE_OFFLINE" ] || echo '{"dl_throughput":250000000,"ul_throughput":20000000}'`,
  // The address is the last argument
  ping: `for ip; do :; done; echo "$ip" >> "${pings}"
case " $FAKE_SILENT " in *" $ip "*) exit 2;; esac
i=0; while [ $i -lt 24 ]; do echo "64 bytes from $ip: icmp_seq=$i ttl=64 time=5.0 ms"; i=$((i+1)); done`,
};
for (const [name, script] of Object.entries(COMMANDS)) fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
process.env.PATH = `${bin}:/bin`;
os.networkInterfaces = () => ({ en0: [{ address: "192.0.2.10", netmask: "255.255.255.0", family: "IPv4", mac: "00:00:5e:00:53:10", internal: false, cidr: "192.0.2.10/24" }] });

let server: RunningServer;
let home: string;
const post = async (route: string) => {
  const r = await fetch(`${server.url}/api/${route}`, { method: "POST" });
  return { status: r.status, error: ((await r.json()) as { error?: string }).error };
};
const health = async () => (await (await fetch(`${server.url}/api/networks/${home}/health`)).json()) as NetworkHealth;
const pinged = () => fs.readFileSync(pings, "utf8").trim().split("\n");

before(async () => {
  process.env.FAKE_ROUTER = ROUTER;
  const dir = tempDir();
  server = await startServer({ port: 0, dataDir: dir, distDir: `${dir}/none` });
});
after(() => server.close());
beforeEach(() => {
  Object.assign(process.env, { FAKE_ROUTER: ROUTER, FAKE_SILENT: "", FAKE_OFFLINE: "" });
  fs.writeFileSync(pings, "");
});

describe("tests on the Health page", () => {
  test("need a network that's been scanned", async () => {
    assert.equal((await post("connection-check")).status, 400);
    const at = new Date().toISOString();
    store.recordScan(
      { id: "scan-1", networkId: "", startedAt: at, finishedAt: at, durationMs: 1, network: network(), devices: [], findings: [], resolvedFindings: [], nmapUsed: false, score: 100 },
      {},
      { routerMac: ROUTER, cidr: "192.0.2.0/24", wifiName: null, routerName: "Example" },
    );
    home = store.currentNetworkId!;
    assert.equal(store.connection, "known");
  });

  test("a quick check is saved", async () => {
    assert.equal((await post("connection-check")).status, 200);
    const [check] = (await health()).checks;
    assert.deepEqual(check!.quiet, { router: { ms: 5, lostPct: 0 }, internet: { ms: 5, lostPct: 0 } });
    assert.equal(check!.busy, null);
    assert.equal(check!.signalDbm, -55);
    assert.equal(server.running(), null);
  });

  test("a speed test runs alone, and times the same server quiet and busy", async () => {
    process.env.FAKE_SILENT = "1.1.1.1";
    const running = post("speed-test");
    while (!server.running()) await new Promise((r) => setTimeout(r, 10));
    assert.equal(server.running(), "test");
    for (const other of ["speed-test", "connection-check", "scan"]) assert.equal((await post(other)).status, 409, other);
    assert.equal((await fetch(`${server.url}/api/networks/${home}`, { method: "DELETE" })).status, 409);
    assert.equal((await running).status, 200);
    const { speedTests, checks } = await health();
    assert.equal(speedTests[0]!.downMbps, 250);
    assert.equal(checks[0]!.busy!.internet.ms, 5);
    assert.deepEqual(pinged().filter((ip) => ip !== "192.0.2.1"), ["1.1.1.1", "8.8.8.8", "8.8.8.8"], "the silent server isn't tried again while busy");
  });

  test("a failed speed test isn't saved, but the check before it is", async () => {
    const earlier = await health();
    process.env.FAKE_OFFLINE = "1";
    process.env.FAKE_SILENT = "1.1.1.1 8.8.8.8";
    const { status, error } = await post("speed-test");
    assert.equal(status, 502);
    assert.match(error!, /didn’t finish/);
    const { speedTests, checks } = await health();
    assert.equal(speedTests.length, earlier.speedTests.length);
    assert.equal(checks.length, earlier.checks.length + 1);
    assert.equal(checks[0]!.quiet.internet.ms, null);
    assert.equal(checks[0]!.busy, null);
    assert.equal(server.running(), null, "another test can start");
  });

  test("nothing is saved if the Mac changed networks, even before the app has noticed", async () => {
    const earlier = await health();
    const running = post("speed-test");
    while (!pinged().includes("1.1.1.1")) await new Promise((r) => setTimeout(r, 10));
    process.env.FAKE_ROUTER = "00:00:5e:00:53:99";
    const { status, error } = await running;
    assert.equal(status, 502);
    assert.match(error!, /network changed/);
    assert.equal((await post("connection-check")).status, 502, "nor started before it has caught up");
    assert.deepEqual(await health(), earlier);
  });
});

test("sign-ins to a router are limited, so nothing can guess its password through the app", async () => {
  for (let i = 0; i < 5; i++) assert.equal((await post(`networks/${home}/router-login`)).status, 400);
  const { status, error } = await post(`networks/${home}/router-login`);
  assert.equal(status, 429);
  assert.match(error!, /wait 5 minutes/);
  assert.equal((await fetch(`${server.url}/api/state`)).status, 200, "nothing else is limited");
});
