import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, test } from "node:test";
import { closeDb, setDataDir } from "../server/db.ts";
import { analyze } from "../server/scanner/analyze.ts";
import { store, type NetworkIdentity } from "../server/store.ts";
import type { Device } from "../shared/types.ts";
import { device, network, PRINTER, ROUTER, tempDir, stayed } from "./helpers.ts";

// Starts from made-up data saved before networks existed, so the upgrade is tested along the way
const dir = tempDir();
const old = new DatabaseSync(path.join(dir, "wifi-detective.db"));
old.exec(fs.readFileSync(new URL("./fixtures/v3.sql", import.meta.url), "utf8"));
old.close();
setDataDir(dir);
after(closeDb);
store.init();

const OTHER_ROUTER = "00:00:5e:00:53:11";
const PHONE = "00:00:5e:00:53:03";
const HOME: NetworkIdentity = { routerMac: ROUTER, cidr: "unknown", wifiName: null, routerName: null };
const UPSTAIRS: NetworkIdentity = { routerMac: OTHER_ROUTER, cidr: "198.51.100.0/24", wifiName: null, routerName: "Example mesh" };

let n = 0;
const at = (i: number) => new Date(Date.parse("2026-02-01T10:00:00.000Z") + i * 3_600_000).toISOString();

/** Saves a scan the way runScan does: devices are judged against what's known on that network. */
function scan(identity: NetworkIdentity, macs: string[]) {
  const i = ++n;
  const known = store.knownOn(identity);
  const devices: Device[] = macs.map((mac) => {
    const k = known[mac];
    return device({ mac, ip: `198.51.100.${i}`, isGateway: mac === identity.routerMac, isNew: !k?.seenHere, trusted: k?.trusted ?? false, nickname: k?.nickname ?? null, firstSeen: k?.seenHere ? k.firstSeen : at(i), lastSeen: at(i) });
  });
  const net = network({ cidr: identity.cidr });
  const result = { id: `net-scan-${i}`, networkId: "", startedAt: at(i), finishedAt: at(i), durationMs: 1, network: net, devices, resolvedFindings: [], nmapUsed: false, ...analyze([], net, devices, store.hasPriorScanOn(identity)) };
  store.recordScan(stayed, result, Object.fromEntries(devices.map((d) => [d.mac, { mac: d.mac, firstSeen: known[d.mac]?.firstSeen ?? at(i), lastSeen: at(i), lastIp: d.ip, trusted: d.trusted, nickname: d.nickname }])), identity);
  return store.lastScan!;
}

test("networks", async (t) => {
  let home = "";
  let upstairs = "";

  await t.test("scans saved before networks existed become one network, named after its router", () => {
    const [only, ...rest] = store.networks;
    assert.equal(rest.length, 0);
    assert.equal(only!.name, "Example router network");
    assert.equal(only!.routerMac, ROUTER);
    assert.equal(only!.routerName, "Example router");
    assert.equal(only!.scanCount, 2);
    home = only!.id;
    assert.equal(store.currentNetworkId, home);
    assert.equal(store.lastScan!.id, "scan-2");
    assert.equal(store.history.length, 2);
    assert.ok(store.dhcp.latest, "the DHCP check moves with its network");
    assert.ok(store.deepResults[PRINTER], "so do deep scans");
  });

  await t.test("opening again changes nothing", () => {
    store.init();
    assert.equal(store.networks.length, 1);
  });

  await t.test("a different router is a different network, with its own history", () => {
    const s = scan(UPSTAIRS, [OTHER_ROUTER, PRINTER, PHONE]);
    upstairs = s.networkId;
    assert.notEqual(upstairs, home);
    assert.equal(store.networks.length, 2);
    assert.equal(store.networks.find((x) => x.id === upstairs)!.name, "Example mesh network");
    assert.equal(store.currentNetworkId, upstairs);
    assert.deepEqual(store.history.map((h) => h.id), [s.id]);
    assert.equal(store.dhcp.latest, null, "the other network's DHCP check doesn't apply here");
    assert.deepEqual(store.deepResults, {});
    // Everything on a first scan was there from the start, so none of it stands out as a newcomer
    assert.ok(s.devices.every((d) => !d.isNew));
  });

  await t.test("the other network's results are still there to look at", () => {
    const v = store.view(home)!;
    assert.equal(v.lastScan!.id, "scan-2");
    assert.equal(v.history.length, 2);
    assert.ok(v.dhcp.latest);
    assert.equal(store.view("no-such-network"), null);
  });

  await t.test("new devices and findings are judged against the same network only", () => {
    const s = scan(UPSTAIRS, [OTHER_ROUTER, PRINTER, PHONE]);
    assert.ok(s.devices.every((d) => !d.isNew));
    const back = scan(HOME, [ROUTER, PRINTER, PHONE]);
    assert.equal(store.currentNetworkId, home);
    assert.deepEqual(back.devices.filter((d) => d.isNew).map((d) => d.mac), [PHONE]);
  });

  await t.test("by default, trust and nicknames apply on every network", () => {
    assert.equal(store.settings.trustScope, "shared");
    store.updateDevice(PHONE, { trusted: true, nickname: "Example phone" }, home);
    const phone = store.view(upstairs)!.lastScan!.devices.find((d) => d.mac === PHONE)!;
    assert.deepEqual([phone.trusted, phone.nickname], [true, "Example phone"]);
  });

  await t.test("kept separately, each network starts with the shared choices, then changes alone", () => {
    store.updateSettings({ trustScope: "network" });
    const phoneOn = (id: string) => store.view(id)!.lastScan!.devices.find((d) => d.mac === PHONE)!;
    assert.deepEqual([phoneOn(upstairs).trusted, phoneOn(upstairs).nickname], [true, "Example phone"]);
    store.updateDevice(PHONE, { trusted: false, nickname: "Guest phone" }, upstairs);
    assert.deepEqual([phoneOn(upstairs).trusted, phoneOn(upstairs).nickname], [false, "Guest phone"]);
    assert.deepEqual([phoneOn(home).trusted, phoneOn(home).nickname], [true, "Example phone"]);
  });

  await t.test("sharing again keeps the most recent choice for each device", () => {
    store.updateSettings({ trustScope: "shared" });
    for (const id of [home, upstairs]) {
      const phone = store.view(id)!.lastScan!.devices.find((d) => d.mac === PHONE)!;
      assert.deepEqual([phone.trusted, phone.nickname], [false, "Guest phone"]);
    }
  });

  await t.test("Wi-Fi names are labels: a router's two band names stay one network", () => {
    store.updateSettings({ wifiNames: true });
    // The home network has an automatic name, so it takes the first Wi-Fi name it's seen with
    assert.equal(scan({ ...HOME, wifiName: "Example Wi-Fi" }, [ROUTER, PRINTER]).networkId, home);
    assert.equal(scan({ ...HOME, wifiName: "EXAMPLE WI-FI 5G" }, [ROUTER, PRINTER]).networkId, home);
    assert.equal(scan(HOME, [ROUTER]).networkId, home, "or with no name at all");
    const net = store.networks.find((x) => x.id === home)!;
    assert.deepEqual([net.name, net.nameSource, net.wifiNames], ["Example Wi-Fi", "wifi", ["Example Wi-Fi", "EXAMPLE WI-FI 5G"]]);
    assert.equal(store.networks.length, 2);
  });

  await t.test("a guest network on its own address range is its own network, with a name of its own", () => {
    const guest = scan({ ...UPSTAIRS, cidr: "203.0.113.0/24" }, [OTHER_ROUTER, PHONE]);
    assert.notEqual(guest.networkId, upstairs);
    // Same router, so the router's name alone would repeat the upstairs network's name
    assert.equal(store.networks.find((x) => x.id === guest.networkId)!.name, "Example mesh network (203.0.113.x)");
    store.forgetNetwork(guest.networkId);
  });

  await t.test("a name you give is kept, and the network is still found by its router and address range", () => {
    assert.ok(store.renameNetwork(upstairs, "Upstairs"));
    store.updateSettings({ wifiNames: true });
    const s = scan({ ...UPSTAIRS, wifiName: "Example upstairs Wi-Fi" }, [OTHER_ROUTER]);
    assert.equal(s.networkId, upstairs);
    const net = store.networks.find((x) => x.id === upstairs)!;
    assert.deepEqual([net.name, net.nameSource, net.routerMac, net.cidr], ["Upstairs", "user", OTHER_ROUTER, UPSTAIRS.cidr]);
    assert.deepEqual(net.wifiNames, ["Example upstairs Wi-Fi"]);
    assert.ok(!store.renameNetwork("no-such-network", "x"));
  });

  await t.test("going back to the automatic name uses the first Wi-Fi name", () => {
    assert.ok(store.renameNetwork(upstairs, null));
    const net = store.networks.find((x) => x.id === upstairs)!;
    assert.deepEqual([net.name, net.nameSource], ["Example upstairs Wi-Fi", "wifi"]);
  });

  await t.test("after its scans are deleted, a network starts fresh, as if it had never been scanned", () => {
    const before = scan(UPSTAIRS, [OTHER_ROUTER, PRINTER, PHONE]);
    assert.ok(store.forgetNetwork(before.networkId));
    const again = scan(UPSTAIRS, [OTHER_ROUTER, PRINTER, PHONE]);
    assert.notEqual(again.networkId, before.networkId);
    assert.ok(again.devices.every((d) => !d.isNew), "a first scan has no newcomers");
    assert.ok(again.devices.every((d) => d.firstSeen === again.finishedAt), "every device is first seen now");
    assert.deepEqual(store.history.map((h) => h.id), [again.id]);
    const net = store.networks.find((x) => x.id === again.networkId)!;
    assert.deepEqual([net.nameSource, net.scanCount], ["router", 1]);
    upstairs = again.networkId;
  });

  await t.test("forgetting a network deletes its history but not devices seen elsewhere", () => {
    assert.ok(store.forgetNetwork(home));
    assert.deepEqual(store.networks.map((x) => x.id), [upstairs]);
    assert.equal(store.view(home), null);
    assert.equal(store.currentNetworkId, upstairs);
    assert.ok(store.known[PHONE] && store.known[PRINTER]);
    assert.equal(store.known[ROUTER], undefined, "the home router was only ever seen at home");
  });

  await t.test("the connected network is followed as the Mac moves, even before it's scanned", () => {
    assert.equal(store.connection, "checking");
    store.setConnection({ routerMac: OTHER_ROUTER, cidr: UPSTAIRS.cidr });
    assert.deepEqual([store.connection, store.currentNetworkId], ["known", upstairs]);
    // A network that's never been scanned has nothing to show yet, rather than another network's results
    store.setConnection({ routerMac: "00:00:5e:00:53:21", cidr: "203.0.113.0/24" });
    assert.deepEqual([store.connection, store.currentNetworkId, store.lastScan, store.history], ["new", null, null, []]);
    assert.equal(store.dhcp.latest, null);
    store.setConnection(null);
    assert.deepEqual([store.connection, store.currentNetworkId], ["offline", null]);
  });
});
