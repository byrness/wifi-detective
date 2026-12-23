import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, test } from "node:test";
import { mergeIpv6Ports, parseNdp } from "../server/scanner/ipv6.ts";
import { readText } from "../server/scanner/util.ts";
import { controlUrls, parseReply, readList, readPortForwards } from "../server/scanner/upnp.ts";

const ROUTER = "192.0.2.1";
const service = (type: string, url: string) => `<service><serviceType>urn:schemas-upnp-org:service:${type}</serviceType><controlURL>${url}</controlURL></service>`;
const entry = (port: number, over = "") =>
  `<s:Envelope><s:Body><u:Reply xmlns:u="x"><NewRemoteHost></NewRemoteHost><NewExternalPort>${port}</NewExternalPort><NewProtocol>TCP</NewProtocol><NewInternalPort>80</NewInternalPort><NewInternalClient>192.0.2.5</NewInternalClient><NewEnabled>1</NewEnabled><NewPortMappingDescription>Game &amp; chat</NewPortMappingDescription>${over}</u:Reply></s:Body></s:Envelope>`;
const fault = (code: number) => `<s:Fault><detail><UPnPError><errorCode>${code}</errorCode></UPnPError></detail></s:Fault>`;
const replies = (...list: string[]) => (i: number) => Promise.resolve(list[i] ?? fault(713));

describe("reading the router's forwards", () => {
  test("finds the forwarding service, and only on the router itself", () => {
    const xml = service("Layer3Forwarding:1", "/l3") + service("WANIPConnection:1", "/ctl/IPConn") + service("WANPPPConnection:1", "http://203.0.113.9/steal");
    assert.deepEqual(controlUrls(xml, `http://${ROUTER}:5000/desc.xml`, ROUTER), [{ url: `http://${ROUTER}:5000/ctl/IPConn`, service: "urn:schemas-upnp-org:service:WANIPConnection:1" }]);
  });

  test("reads an entry", () => {
    assert.deepEqual(parseReply(entry(8080)), { entry: { protocol: "TCP", externalPort: 8080, ip: "192.0.2.5", internalPort: 80, enabled: true, description: "Game & chat" } });
    assert.equal(parseReply("<html>Not found</html>"), null);
  });

  test("reads to the end of the list", async () => {
    assert.deepEqual((await readList(replies(entry(1), entry(2))))?.map((e) => e.externalPort), [1, 2]);
    assert.deepEqual(await readList(replies()), []);
  });

  test("never passes off a refusal or a broken-off list as a complete one", async () => {
    assert.equal(await readList(() => Promise.resolve(fault(401))), null);
    assert.equal(await readList((i) => (i ? Promise.reject(new Error("timeout")) : Promise.resolve(entry(1)))), null);
  });

  test("asks a router over HTTP, using only the request that reads", async () => {
    const asked = new Set<string>();
    const router = http.createServer((req, res) => {
      if (req.method === "GET") return res.end(service("WANIPConnection:1", "/ctl"));
      asked.add(String(req.headers.soapaction));
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        const i = Number(body.match(/<NewPortMappingIndex>(\d+)</)![1]);
        res.statusCode = i < 2 ? 200 : 500; // the end of the list is an error, as real routers send it
        res.end(i < 2 ? entry(8000 + i) : fault(713));
      });
    });
    await new Promise<void>((r) => router.listen(0, "127.0.0.1", r));
    try {
      const list = await readPortForwards("127.0.0.1", [`http://127.0.0.1:${(router.address() as AddressInfo).port}/desc.xml`]);
      assert.deepEqual(list?.map((e) => e.externalPort), [8000, 8001]);
      assert.deepEqual([...asked], ['"urn:schemas-upnp-org:service:WANIPConnection:1#GetGenericPortMappingEntry"']);
    } finally {
      router.close();
    }
  });

  test("stops when a router repeats itself", async () => {
    assert.equal((await readList(() => Promise.resolve(entry(1))))?.length, 1);
  });
});

describe("a router that sends nonsense", () => {
  test("can't tie up the app", () => {
    for (const junk of ["<service>", "<URLBase ", "<service><controlURL "]) {
      const started = performance.now();
      assert.deepEqual(controlUrls(junk.repeat(30_000), "http://192.0.2.1/", "192.0.2.1"), []);
      assert.ok(performance.now() - started < 500, junk);
    }
  });

  test("has its reply cut off if it's too long", async () => {
    assert.equal(await readText(new Response("é".repeat(50)), 100), "é".repeat(50));
    await assert.rejects(readText(new Response("x".repeat(101)), 100), /too long/);
    assert.equal(await readText(new Response(null)), "");
  });
});

describe("IPv6", () => {
  test("reads macOS's neighbor list", () => {
    const out = `Neighbor                Linklayer Address  Netif Expire    St Flgs Prbs
2001:db8::5             0:0:5e:0:53:2      en0   23h48m47s S
fe80::5%en0             0:0:5e:0:53:2      en0   4s        R  R
fe80::6%en0             (incomplete)       en0   expired   N
fe80::7%en1             0:0:5e:0:53:3      en1   4s        R`;
    assert.deepEqual(parseNdp(out, "en0"), [
      { ip: "2001:db8::5", mac: "00:00:5e:00:53:02" },
      { ip: "fe80::5", mac: "00:00:5e:00:53:02" },
    ]);
  });

  test("marks ports that answer over both, and adds ones only IPv6 shows", () => {
    assert.deepEqual(mergeIpv6Ports([{ port: 80, service: "HTTP" }, { port: 443, service: "HTTPS" }], [80, 23]), [
      { port: 23, service: "Telnet", ipv6: "only" },
      { port: 80, service: "HTTP", ipv6: "also" },
      { port: 443, service: "HTTPS" },
    ]);
  });
});
