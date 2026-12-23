import assert from "node:assert/strict";
import { test } from "node:test";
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
