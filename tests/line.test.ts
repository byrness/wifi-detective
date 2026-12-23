import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, test } from "node:test";
import { parseSecondRouter, watchLine } from "../server/routers/line.ts";
import { attBgw320Sample, linePage } from "./routers/att-bgw320.ts";

// A stand-in router, so nothing here touches a real network
let port: number;
let model: boolean;
let line: (string | null)[];
const server = http.createServer((req, res) => {
  const page = req.url === attBgw320Sample.line!.page ? line.shift() : model ? attBgw320Sample.pages[req.url!] : undefined;
  if (page === null) return; // never answers
  res.writeHead(page === undefined ? 404 : 200).end(page);
});
before(() => new Promise<void>((ready) => server.listen(0, "127.0.0.1", () => ((port = (server.address() as AddressInfo).port), ready()))));
after(() => {
  server.close();
  server.closeAllConnections();
});
beforeEach(() => void (model = true));

const check = async (pages: (string | null)[], gateway: string | null = "127.0.0.1", next: () => Promise<string | null> = async () => null) => {
  line = pages;
  return (await watchLine(gateway, { port, limitMs: 400, next }))();
};
const said = { provider: "AT&T", router: "BGW320-505" };

test("only errors that appear during the check count", async () => {
  assert.deepEqual(await check([linePage("Up", 500, 20), linePage("Up", 500, 20)]), { ...said, up: true, newErrors: 0 });
  assert.deepEqual(await check([linePage("Up", 500, 20), linePage("Up", 530, 25)]), { ...said, up: true, newErrors: 35 });
});

test("a restart, a missing reading or a missing count gives no number", async () => {
  assert.deepEqual(await check([linePage("Up", 500, 0), linePage("Up", 3, 0)]), { ...said, up: true, newErrors: null });
  assert.deepEqual(await check(["", linePage("Up", 3, 0)]), { ...said, up: true, newErrors: null });
  assert.deepEqual(await check([linePage("Up", 1, 0), linePage("Up", "n/a", 0)]), { ...said, up: true, newErrors: null });
});

test("it says when the line is down, or couldn't be read", async () => {
  assert.deepEqual(await check([linePage("Up", 0, 0), linePage("Down", 0, 0)]), { ...said, up: false, newErrors: 0 });
  for (const bad of ["", "<html>Sign in</html>", null]) assert.deepEqual(await check([linePage("Up", 0, 0), bad]), { ...said, up: null, newErrors: null });
});

test("other routers, and none at all, give nothing", async () => {
  assert.equal(await check([], null), null);
  model = false;
  assert.equal(await check([]), null);
  assert.equal(await check([], "127.0.0.1", async () => { throw new Error("Oops"); }), null);
  assert.equal(await check([], "127.0.0.1", () => new Promise(() => {})), null, "one that never finishes is given up on");
});

test("only a second router in the home is ever asked", () => {
  const hop = (ip: string) => `traceroute to 1.1.1.1 (1.1.1.1), 2 hops max, 40 byte packets\n 2  ${ip}  5.107 ms\n`;
  assert.equal(parseSecondRouter(hop("192.168.1.254")), "192.168.1.254");
  for (const out of [hop("10.0.0.1"), hop("172.16.0.1"), hop("100.64.0.1"), hop("203.0.113.1"), hop("1.1.1.1"), " 2  *\n", ""]) assert.equal(parseSecondRouter(out), null, out);
});
