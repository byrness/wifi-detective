import assert from "node:assert/strict";
import dgram from "node:dgram";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { test, type TestContext } from "node:test";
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
  // If the test fails partway, an open socket would keep the whole run going
  t.after(() => {
    try {
      create.mock.calls[0]?.result?.close();
    } catch {
      /* the search closed it */
    }
  });
  return () => create.mock.calls[0]!.result!;
}

/** Waits for replies to reach the search, however long that takes */
const replies = (socket: dgram.Socket, count: number) =>
  new Promise<void>((resolve) => {
    let n = 0;
    socket.on("message", () => ++n === count && resolve());
  });

const problem = (syscall: string) => Object.assign(new Error(`${syscall} ENETDOWN 192.0.2.10`), { code: "ENETDOWN", syscall });
const TYPES = ["ssdp:all", "upnp:rootdevice", "urn:schemas-upnp-org:device:InternetGatewayDevice:1"];

// The search's own timers only move when a test says so, so nothing depends on how fast the computer is. A reply that
// never comes fails the test, rather than leaving it waiting
const timeout = 20_000;

test("searches twice and reads each device's description", { timeout }, async (t) => {
  const { asked, to } = await fakeDevice(t);
  const socket = searchSocket(t);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const search = ssdpDiscover(4000, to);
  await replies(socket(), 3);
  assert.deepEqual([...asked].sort(), [...TYPES].sort());
  t.mock.timers.tick(1000);
  await replies(socket(), 3);
  assert.deepEqual([...asked].sort(), [...TYPES, ...TYPES].sort());
  t.mock.timers.tick(3000);
  const found = await search;
  assert.deepEqual([...found.keys()], ["127.0.0.1"]);
  assert.equal(found.get("127.0.0.1")!.friendlyName, "Example TV");
  assert.equal(found.get("127.0.0.1")!.model, "EX-200");
});

test("a socket error before the second search stops it, and keeps what was found", { timeout }, async (t) => {
  const { asked, to } = await fakeDevice(t);
  const logged = t.mock.method(console, "error", () => {});
  const socket = searchSocket(t);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const search = ssdpDiscover(4000, to);
  await replies(socket(), 3);
  socket().emit("error", problem("recvmsg"));
  assert.doesNotThrow(() => t.mock.timers.tick(5000)); // past when the second search and the end were due
  const found = await search;
  assert.equal(found.get("127.0.0.1")?.friendlyName, "Example TV");
  assert.equal(asked.length, 3);
  assert.deepEqual(logged.mock.calls.map((c) => c.arguments), [["UPnP search stopped early:", "ENETDOWN"]]);
});

test("finds nothing, rather than failing, if the socket breaks before any reply, even twice", async (t) => {
  t.mock.method(console, "error", () => {});
  const socket = searchSocket(t);
  const search = ssdpDiscover(1000, { address: "127.0.0.1", port: 9 });
  socket().emit("error", problem("recvmsg"));
  assert.doesNotThrow(() => socket().emit("error", problem("recvmsg")));
  assert.equal((await search).size, 0);
});

test("a search that can't be sent is logged once, without the address, and still tried again", { timeout }, async (t) => {
  const logged = t.mock.method(console, "error", () => {});
  const socket = searchSocket(t);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const search = ssdpDiscover(4000, { address: "127.0.0.1", port: 9 });
  const send = t.mock.method(socket(), "send", (...args: unknown[]) => (args.at(-1) as (e: Error) => void)(problem("send")));
  while (send.mock.callCount() < 3) {
    t.signal.throwIfAborted(); // or this would keep the whole run going after the time limit
    await new Promise(setImmediate);
  }
  t.mock.timers.tick(1000);
  assert.equal(send.mock.callCount(), 6);
  t.mock.timers.tick(3000);
  assert.equal((await search).size, 0);
  assert.equal(send.mock.callCount(), 6);
  assert.deepEqual(logged.mock.calls.map((c) => c.arguments), [["UPnP search had a problem:", "ENETDOWN"]]);
});
