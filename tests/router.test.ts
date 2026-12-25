import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, test } from "node:test";
import { readRouterPage } from "../server/scanner/router-page.ts";
import { routerPage } from "../shared/router.ts";
import type { OpenPort } from "../shared/types.ts";
import { device, network, ports } from "./helpers.ts";

const page = (openPorts: OpenPort[], over = {}) => routerPage({ network: network(over), devices: [device({ openPorts: ports(80, 443) }), device({ isGateway: true, openPorts })] });

test("the router's page uses HTTPS when it can", () => {
  assert.equal(page(ports(53, 80, 443)), "https://192.0.2.1/");
  assert.equal(page(ports(53, 80)), "http://192.0.2.1/");
});

test("there's no link when no page was found, even if another device has one", () => {
  assert.equal(page(ports(53)), null);
  assert.equal(page([{ port: 443, service: "HTTPS", ipv6: "only" }]), null, "the link is to its IPv4 address");
  assert.equal(page(ports(443), { gateway: null }), null);
  assert.equal(page(ports(443), { gateway: "example.com" }), null);
  assert.equal(routerPage(null), null);
});

test("a page the scan found at the router's own address is used instead", () => {
  assert.equal(page(ports(80), { routerPage: "https://192.0.2.1:8092/index.html" }), "https://192.0.2.1:8092/index.html");
  assert.equal(page(ports(80), { routerPage: "https://elsewhere.example/" }), "http://192.0.2.1/", "only the router's own address");
});

describe("a router that sends you to a name", () => {
  const IP = "127.0.0.1";
  let location: string | undefined;
  let status = 200;
  const front = http.createServer((_req, res) => res.writeHead(location ? 307 : 200, location ? { location } : {}).end());
  const settings = http.createServer((_req, res) => res.writeHead(status).end());
  const listen = (s: http.Server) => new Promise<number>((ready) => s.listen(0, IP, () => ready((s.address() as AddressInfo).port)));
  let port: number;
  let target: number;
  before(async () => void ([port, target] = await Promise.all([listen(front), listen(settings)])));
  after(() => [front, settings].forEach((s) => s.close()));
  const missing = () => Promise.reject(new Error("ENOTFOUND"));
  const find = (lookup: (host: string) => Promise<string[]>) => readRouterPage(IP, ports(port), lookup, { http: port, https: 0 });

  test("is linked by address when the name can't be looked up, or leads elsewhere", async () => {
    location = `http://router.example:${target}/index.html`;
    status = 200;
    assert.equal(await find(missing), `http://${IP}:${target}/index.html`);
    assert.equal(await find(async () => ["203.0.113.1"]), `http://${IP}:${target}/index.html`);
  });

  test("keeps the ordinary link when the name works", async () => {
    location = `http://router.example:${target}/`;
    assert.equal(await find(async () => [IP]), null);
  });

  test("keeps the ordinary link when the router has no such page, or doesn't redirect to a name", async () => {
    location = `http://router.example:${target}/`;
    status = 404;
    assert.equal(await find(missing), null);
    location = "/login.html";
    assert.equal(await find(missing), null);
    location = undefined;
    assert.equal(await find(missing), null);
  });
});
