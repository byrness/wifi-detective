import assert from "node:assert/strict";
import { after, test } from "node:test";
import { closeDb, setDataDir } from "../server/db.ts";
import { analyze } from "../server/scanner/analyze.ts";
import { store } from "../server/store.ts";
import { deviceName, nameInText } from "../shared/names.ts";
import { device, network, ports, PRINTER, ROUTER, stayed, tempDir } from "./helpers.ts";

setDataDir(tempDir());
after(closeDb);
store.init();

const upnp = { friendlyName: "Living room" };

test("the best name wins, and yours always comes first", () => {
  const name = (over: Parameters<typeof device>[0]) => deviceName(device(over));
  assert.equal(name({ nickname: "Mine", upnp, hostname: "tv.example" }), "Mine");
  assert.equal(name({ upnp, hostname: "tv.example" }), "Living room");
  assert.equal(name({ hostname: "tv.example" }), "tv.example");
  assert.equal(name({ hostname: "espressif", vendor: "Example Corp" }), "Example device");
  assert.equal(name({ hostname: "espressif", vendor: null }), "espressif");
  assert.equal(name({ hostname: null, vendor: null }), "Unknown device");
  assert.equal(nameInText(device({ hostname: null, vendor: null })), "Unknown device at 192.0.2.2");
});

test("findings already saved follow a new nickname, and go back when it's cleared", () => {
  const at = "2026-02-01T10:00:00.000Z";
  const d = device({ hostname: "printer.example", openPorts: ports(23) });
  const net = network();
  const identity = { routerMac: ROUTER, cidr: net.cidr, wifiName: null, routerName: null };
  const known = { [d.mac]: { mac: d.mac, firstSeen: at, lastSeen: at, lastIp: d.ip, trusted: false, nickname: null, hostname: d.hostname } };
  store.recordScan(stayed, { id: "s", networkId: "", startedAt: at, finishedAt: at, durationMs: 1, network: net, devices: [d], resolvedFindings: [], nmapUsed: false, ...analyze([], net, [d], false) }, known, identity);
  const id = store.lastScan!.networkId;
  const title = () => store.lastScan!.findings.find((f) => f.id === `port:${PRINTER}:23`)!.title;
  assert.match(title(), / on printer\.example$/);
  store.updateDevice(PRINTER, { nickname: "Office" }, id);
  assert.match(title(), / on Office$/);
  store.updateDevice(PRINTER, { nickname: null }, id);
  assert.match(title(), / on printer\.example$/);
});
