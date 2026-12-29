import assert from "node:assert/strict";
import dgram from "node:dgram";
import type { AddressInfo } from "node:net";
import { after, test, type TestContext } from "node:test";
import { closeDb, setDataDir } from "../server/db.ts";
import { onvifDiscover, onvifUnicast, parseOnvif } from "../server/net/onvif.ts";
import { analyze } from "../server/scanner/analyze.ts";
import { store } from "../server/store.ts";
import { device, network, PRINTER, ROUTER, stayed, tempDir } from "./helpers.ts";

const answer = (types: string, scopes: string, p = "d") =>
  `<?xml version="1.0"?><s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope"><s:Body><${p}:ProbeMatches><${p}:ProbeMatch><${p}:Types>${types}</${p}:Types><${p}:Scopes>${scopes}</${p}:Scopes><${p}:XAddrs>http://192.0.2.5/onvif/device_service</${p}:XAddrs></${p}:ProbeMatch></${p}:ProbeMatches></s:Body></s:Envelope>`;
const CAMERA = answer("dn:NetworkVideoTransmitter tds:Device", "onvif://www.onvif.org/type/video_encoder onvif://www.onvif.org/name/Example%20Cam onvif://www.onvif.org/hardware/EX-100 onvif://www.onvif.org/location/Bedroom");

/** A stand-in camera on this Mac, which answers whatever it's asked */
async function fakeCamera(t: TestContext, reply: string) {
  const asked: string[] = [];
  const sock = dgram.createSocket("udp4");
  sock.on("message", (msg, from) => {
    asked.push(msg.toString());
    sock.send(reply, from.port, from.address);
  });
  await new Promise<void>((r) => sock.bind(0, "127.0.0.1", r));
  t.after(() => sock.close());
  return { asked, port: (sock.address() as AddressInfo).port };
}

test("reads a camera's name and model, but not where it says it is", () => {
  assert.deepEqual(parseOnvif(CAMERA), { video: true, name: "Example Cam", model: "EX-100" });
});

test("copes with other prefixes, missing details and bad encoding", () => {
  assert.deepEqual(parseOnvif(answer("x:NetworkVideoTransmitter", "", "wsdd")), { video: true, name: undefined, model: undefined });
  assert.equal(parseOnvif(answer("dn:NetworkVideoTransmitter", "onvif://www.onvif.org/name/100%"))?.name, "100%");
  assert.equal(parseOnvif(answer("tds:Device", "onvif://www.onvif.org/Profile/Streaming"))?.video, true);
});

test("an ONVIF device without video isn't a camera, and other devices aren't ONVIF", () => {
  assert.equal(parseOnvif(answer("tds:Device", "onvif://www.onvif.org/name/Door"))?.video, false);
  assert.equal(parseOnvif(answer("wsdp:Device pub:Computer", "")), null);
  assert.equal(parseOnvif("<Envelope/>"), null);
  assert.equal(parseOnvif("not xml"), null);
});

test("a huge reply that never closes its tags is read quickly", () => {
  const from = Date.now();
  parseOnvif("<ProbeMatch>" + "<Types ".repeat(9000));
  parseOnvif("<ProbeMatch>" + "<Scopes>".repeat(8000));
  assert.ok(Date.now() - from < 500);
});

test("asks the network twice, for video devices and any others", async (t) => {
  const { asked, port } = await fakeCamera(t, CAMERA);
  const found = await onvifDiscover(300, { address: "127.0.0.1", port });
  assert.deepEqual([...found], [["127.0.0.1", { video: true, name: "Example Cam", model: "EX-100" }]]);
  assert.equal(asked.length, 4);
  assert.equal(asked.filter((q) => q.includes("t:NetworkVideoTransmitter")).length, 2);
  assert.equal(new Set(asked.map((q) => q.match(/uuid:[\w-]+/)![0])).size, 4);
});

test("asks a single device", async (t) => {
  const { port } = await fakeCamera(t, CAMERA);
  assert.deepEqual(await onvifUnicast("127.0.0.1", port), { video: true, name: "Example Cam", model: "EX-100" });
  const other = await fakeCamera(t, "hello");
  assert.equal(await onvifUnicast("127.0.0.1", other.port), null);
});

test("what a camera said is saved with the scan", () => {
  setDataDir(tempDir());
  after(closeDb);
  store.init();
  const at = "2026-02-01T10:00:00.000Z";
  const net = network();
  const onvif = { video: true, name: "Example Cam", model: "EX-100" };
  const devices = [device({ onvif, kind: "camera" }), device({ mac: ROUTER, ip: "192.0.2.1", isGateway: true })];
  const known = Object.fromEntries(devices.map((d) => [d.mac, { mac: d.mac, firstSeen: at, lastSeen: at, lastIp: d.ip, trusted: false, nickname: null }]));
  store.recordScan(
    stayed,
    { id: "s", networkId: "", startedAt: at, finishedAt: at, durationMs: 1, network: net, devices, resolvedFindings: [], nmapUsed: false, ...analyze([], net, devices, false) },
    known,
    { routerMac: ROUTER, cidr: net.cidr, wifiName: null, routerName: null },
  );
  const saved = Object.fromEntries(store.lastScan!.devices.map((d) => [d.mac, d.onvif]));
  assert.deepEqual(saved[PRINTER], onvif);
  assert.equal(saved[ROUTER], undefined);
});
