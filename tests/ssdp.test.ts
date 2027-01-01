import assert from "node:assert/strict";
import dgram from "node:dgram";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { test, type TestContext } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { ssdpDiscover } from "../server/net/multicast.ts";

/** A stand-in UPnP device on this Mac, which answers every search and describes itself */
async function fakeDevice(t: TestContext) {
  const web = http.createServer((_req, res) => res.end("<root><friendlyName>Example TV</friendlyName><modelName>EX-200</modelName></root>"));
  await new Promise<void>((r) => web.listen(0, "127.0.0.1", r));
  t.after(() => web.close());
  const location = `http://127.0.0.1:${(web.address() as AddressInfo).port}/`;
  const asked: string[] = [];
  const sock = dgram.createSocket("udp4");
  sock.on("message", (msg, from) => {
    asked.push(msg.toString().match(/^ST: (.*)$/m)![1]!.trim());
    sock.send(`HTTP/1.1 200 OK\r\nLOCATION: ${location}\r\nST: upnp:rootdevice\r\n\r\n`, from.port, from.address);
  });
  await new Promise<void>((r) => sock.bind(0, "127.0.0.1", r));
  t.after(() => sock.close());
  return { asked, to: { address: "127.0.0.1", port: (sock.address() as AddressInfo).port } };
}

/** The socket the search opens, so a test can break it */
function searchSocket(t: TestContext) {
  const create = t.mock.method(dgram, "createSocket");
  return () => create.mock.calls[0]!.result!;
}

const broken = () => Object.assign(new Error("recvmsg ENETDOWN 192.0.2.10"), { code: "ENETDOWN" });
const TYPES = ["ssdp:all", "upnp:rootdevice", "urn:schemas-upnp-org:device:InternetGatewayDevice:1"];

test("searches twice and reads each device's description", async (t) => {
  const { asked, to } = await fakeDevice(t);
  const found = await ssdpDiscover(400, to);
  assert.deepEqual([...asked].sort(), [...TYPES, ...TYPES].sort());
  assert.deepEqual([...found.keys()], ["127.0.0.1"]);
  assert.equal(found.get("127.0.0.1")!.friendlyName, "Example TV");
  assert.equal(found.get("127.0.0.1")!.model, "EX-200");
});

test("a socket error before the second search stops it, and keeps what was found", async (t) => {
  const { asked, to } = await fakeDevice(t);
  const logged = t.mock.method(console, "error", () => {});
  const socket = searchSocket(t);
  const search = ssdpDiscover(1000, to); // the second search is due after 500 ms
  await wait(200);
  socket().emit("error", broken());
  const found = await search;
  assert.equal(found.get("127.0.0.1")?.friendlyName, "Example TV");
  await wait(1000); // past when the second search and the end were due. Sending then would throw, and fail this test
  assert.equal(asked.length, 3);
  assert.deepEqual(logged.mock.calls.map((c) => c.arguments), [["UPnP search stopped early:", "ENETDOWN"]]);
});

test("a second socket error does no harm", async (t) => {
  const { to } = await fakeDevice(t);
  t.mock.method(console, "error", () => {});
  const socket = searchSocket(t);
  const search = ssdpDiscover(1000, to);
  await wait(200);
  socket().emit("error", broken());
  assert.doesNotThrow(() => socket().emit("error", broken()));
  assert.equal((await search).size, 1);
});

test("finds nothing, rather than failing, if the socket breaks before any reply", async (t) => {
  t.mock.method(console, "error", () => {});
  const socket = searchSocket(t);
  const search = ssdpDiscover(1000, { address: "127.0.0.1", port: 9 });
  socket().emit("error", broken());
  assert.equal((await search).size, 0);
});
