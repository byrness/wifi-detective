import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, describe, mock, test } from "node:test";
import { startServer, type RunningServer } from "../server/app.ts";
import { getDb } from "../server/db.ts";
import { recordUsage } from "../server/jobs/readings.ts";
import { store } from "../server/store.ts";
import type { NetworkHealth } from "../shared/types.ts";
import { pings, resetMac } from "./fake-mac.ts";
import { network, ROUTER, tempDir, stayed } from "./helpers.ts";
import { attBgw320Sample, linePage } from "./routers/att-bgw320.ts";

// A stand-in for the second router's pages. This network's own router has none
const SECOND = "192.168.1.1";
let errors = 0;
const asked = new Set<string>();
const second = http.createServer((req, res) => {
  const page = req.url === attBgw320Sample.line!.page ? linePage("Up", (errors += 40), 0) : attBgw320Sample.pages[req.url!];
  res.writeHead(page === undefined ? 404 : 200).end(page);
});
const realGet = http.get;
mock.method(http, "get", (options: http.RequestOptions, done: (res: http.IncomingMessage) => void) => {
  asked.add(options.host!);
  return realGet({ ...options, host: "127.0.0.1", port: (second.address() as AddressInfo).port, ...(options.host !== SECOND && { path: "/none" }) }, done);
});

let server: RunningServer;
let home: string;
const post = async (route: string) => {
  const r = await fetch(`${server.url}/api/${route}`, { method: "POST" });
  return { status: r.status, error: ((await r.json()) as { error?: string }).error };
};
const health = async () => (await (await fetch(`${server.url}/api/networks/${home}/health`)).json()) as NetworkHealth;
const pinged = () => fs.readFileSync(pings, "utf8").trim().split("\n");

before(async () => {
  await new Promise<void>((ready) => second.listen(0, "127.0.0.1", ready));
  process.env.FAKE_ROUTER = ROUTER;
  const dir = tempDir();
  server = await startServer({ port: 0, accessKey: null, dataDir: dir, distDir: `${dir}/none` });
});
after(() => {
  server.close();
  second.close();
  second.closeAllConnections();
});
beforeEach(() => {
  resetMac();
});

describe("tests on the Health page", () => {
  test("need a network that's been scanned", async () => {
    assert.equal((await post("connection-check")).status, 400);
    const at = new Date().toISOString();
    store.recordScan(
    stayed,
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
    assert.equal(check!.line, null, "no router here can say");
    assert.equal(server.running(), null);
  });

  test("the line to the provider is read before and after, from a second router in the home", async () => {
    process.env.FAKE_SECOND = SECOND;
    assert.equal((await post("connection-check")).status, 200);
    assert.deepEqual((await health()).checks[0]!.line, { provider: "AT&T", router: "BGW320-505", up: true, newErrors: 40 });
    process.env.FAKE_SECOND = "10.0.0.1"; // could be the provider's own
    assert.equal((await post("connection-check")).status, 200);
    assert.equal((await health()).checks[0]!.line, null);
    assert.deepEqual([...asked].sort(), ["192.0.2.1", SECOND]);
  });

  test("a second router that's only reached through a VPN is never asked", async () => {
    process.env.FAKE_SECOND = SECOND;
    for (const vpn of ["1.1.1.1", SECOND]) {
      asked.clear();
      process.env.FAKE_VPN = vpn;
      assert.equal((await post("connection-check")).status, 200);
      assert.equal((await health()).checks[0]!.line, null);
      assert.deepEqual([...asked], ["192.0.2.1"], vpn);
    }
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

describe("a room check", () => {
  const measure = async (body: object) => {
    const r = await fetch(`${server.url}/api/room-check`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    return { status: r.status, error: ((await r.json()) as { error?: string }).error };
  };
  const remove = async (room: string) => (await fetch(`${server.url}/api/networks/${home}/rooms/${encodeURIComponent(room)}`, { method: "DELETE" })).status;
  const rooms = async () => (await health()).rooms;

  test("needs a sensible name", async () => {
    for (const body of [{}, { room: "  " }, { room: 5 }, { room: "x".repeat(41) }, { room: "Office", speed: "yes" }]) assert.equal((await measure(body)).status, 400, JSON.stringify(body));
    assert.deepEqual(await rooms(), []);
  });

  test("saves the signal and reply times, without a speed test unless it's asked for", async () => {
    assert.equal((await measure({ room: "  Living   room " })).status, 200);
    const [{ at, ...check }] = (await rooms()) as [NetworkHealth["rooms"][number]];
    assert.ok(at);
    const good = { ms: 5, lostPct: 0 };
    assert.deepEqual(check, { room: "Living room", signalDbm: -55, lowestDbm: -55, noiseDbm: -92, band: "5 GHz", quiet: { router: good, internet: good }, speed: null });
    assert.equal(server.running(), null);
  });

  test("runs alone, and can test speed", async () => {
    const running = measure({ room: "Office", speed: true });
    while (!server.running()) await new Promise((r) => setTimeout(r, 10));
    assert.equal((await measure({ room: "Kitchen" })).status, 409);
    assert.equal((await running).status, 200);
    assert.deepEqual((await rooms())[0]!.speed, { downMbps: 250, upMbps: 20 });
  });

  test("keeps the rest if the speed test fails, and says so", async () => {
    process.env.FAKE_OFFLINE = "1";
    const { status, error } = await measure({ room: "Attic", speed: true });
    assert.equal(status, 502);
    assert.match(error!, /saved without its speed/);
    assert.equal((await rooms())[0]!.room, "Attic");
    assert.equal((await rooms())[0]!.speed, null);
  });

  test("isn't saved on a cable, or if the Mac changed networks", async () => {
    const earlier = await rooms();
    process.env.FAKE_CABLE = "1";
    assert.match((await measure({ room: "Garage" })).error!, /isn’t connected by Wi-Fi/);
    process.env.FAKE_CABLE = "";
    const running = measure({ room: "Garage", speed: true }); // long enough to move during it
    while (!pinged().includes("1.1.1.1")) await new Promise((r) => setTimeout(r, 10));
    process.env.FAKE_ROUTER = "00:00:5e:00:53:99";
    assert.match((await running).error!, /network changed/);
    assert.deepEqual(await rooms(), earlier);
  });

  test("keeps the last ten of each room, and deletes a room whatever its capitals", async () => {
    for (let i = 0; i < 12; i++) assert.equal((await measure({ room: i % 2 ? "office" : "Office" })).status, 200);
    const names = (await rooms()).map((r) => r.room.toLowerCase());
    assert.equal(names.filter((n) => n === "office").length, 10);
    assert.equal(await remove("OFFICE"), 200);
    assert.deepEqual((await rooms()).map((r) => r.room), ["Attic", "Living room"]);
    assert.equal(await remove("Office"), 404);
  });
});

describe("the data usage timer", () => {
  const readings = () => (getDb().prepare("SELECT COUNT(*) AS n FROM usage_readings").get() as { n: number }).n;
  const wait = (minutes: number) => mock.timers.tick(minutes * 60_000);
  beforeEach(() => {
    process.env.FAKE_SECOND = SECOND;
    asked.clear();
  });
  after(() => mock.timers.reset());

  test("reads the totals as often as Settings says, and not at all when it's off", async () => {
    mock.timers.enable({ apis: ["Date"], now: Date.now() });
    await recordUsage();
    assert.equal(readings(), 1, "straight away");
    wait(30);
    await recordUsage();
    assert.equal(readings(), 1, "every hour unless it's changed");
    wait(30);
    await recordUsage();
    assert.equal(readings(), 2);
    store.updateSettings({ usageMinutes: 0 });
    wait(24 * 60);
    asked.clear();
    await recordUsage();
    assert.equal(readings(), 2);
    assert.equal(asked.size, 0);
    store.updateSettings({ usageMinutes: 60 });
  });

  test("drops a reading taken while the Mac changed networks, then tries again once it's back", async () => {
    const reading = recordUsage();
    while (!asked.size) await new Promise((r) => setImmediate(r));
    process.env.FAKE_ROUTER = "00:00:5e:00:53:99";
    await reading;
    assert.equal(readings(), 2);
    process.env.FAKE_ROUTER = ROUTER;
    await recordUsage();
    assert.equal(readings(), 3);
  });

  test("tries again soon after a failure, if this network's router has given totals before", async () => {
    wait(60);
    process.env.FAKE_SECOND = "";
    await recordUsage();
    assert.equal(readings(), 3);
    process.env.FAKE_SECOND = SECOND;
    wait(5);
    await recordUsage();
    assert.equal(readings(), 4);
  });
});

test("sign-ins to a router are limited, so nothing can guess its password through the app", async () => {
  for (let i = 0; i < 5; i++) assert.equal((await post(`networks/${home}/router-login`)).status, 400);
  const { status, error } = await post(`networks/${home}/router-login`);
  assert.equal(status, 429);
  assert.match(error!, /wait 5 minutes/);
  assert.equal((await fetch(`${server.url}/api/state`)).status, 200, "nothing else is limited");
});
