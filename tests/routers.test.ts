import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { after, before, beforeEach, describe, test } from "node:test";
import { setDataDir } from "../server/db.ts";
import type { RouterAdapter } from "../server/routers/adapter.ts";
import { routerClient, type NamedOverrides } from "../server/net/router-client.ts";
import { ADAPTERS, readRouter } from "../server/routers/index.ts";
import { store } from "../server/store.ts";
import { hasWeakSignal, linkText } from "../shared/signal.ts";
import type { DeviceLink } from "../shared/types.ts";
import { device, network, ROUTER, tempDir, stayed } from "./helpers.ts";
import { asusSample } from "./routers/asus.ts";
import { attBgw320Sample, entry } from "./routers/att-bgw320.ts";
import { merakiMxSample, port as internetPort, statusPage } from "./routers/meraki-mx.ts";
import { mac, type RouterSample } from "./routers/sample.ts";
import { tplinkDecoSample } from "./routers/tplink-deco.ts";

/** Add your router's sample here */
const SAMPLES: RouterSample[] = [attBgw320Sample, tplinkDecoSample, asusSample, merakiMxSample];

// A stand-in router, so nothing here touches a real network
type Reply = (res: http.ServerResponse) => void;
let pages = new Map<string, string | Reply>();
let asked: string[] = [];
let port: number;
let namedPages: Record<string, string> = {};
let hosts: (string | undefined)[] = [];
let secure: https.Server;
let named: NamedOverrides;
const listen = (s: http.Server | https.Server) => new Promise<number>((ready) => s.listen(0, "127.0.0.1", () => ready((s.address() as AddressInfo).port)));
const server = http.createServer((req, res) => {
  asked.push(`${req.method} ${req.url}`);
  const page = pages.get(req.url!);
  if (typeof page === "function") page(res);
  else if (page === undefined) res.writeHead(404).end("Not found");
  else res.end(page);
});
const dir = tempDir();
before(async () => {
  const [key, cert] = [path.join(dir, "key.pem"), path.join(dir, "cert.pem")];
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", cert, "-days", "2", "-subj", `/CN=${merakiMxSample.named!.name}`], { stdio: "ignore" });
  const ca = fs.readFileSync(cert);
  secure = https.createServer({ key: fs.readFileSync(key), cert: ca }, (req, res) => {
    asked.push(`${req.method} https ${req.url}`);
    hosts.push(req.headers.host);
    const page = namedPages[req.url!];
    if (page === undefined) res.writeHead(404).end("Not found");
    else res.end(page);
  });
  port = await listen(server);
  named = { port: await listen(secure), ca };
});
after(() => {
  for (const s of [server, secure]) {
    s.close();
    s.closeAllConnections();
  }
});
beforeEach(() => void (asked = []));
type Shown = Pick<RouterSample, "named"> & { pages: Record<string, string | Reply> };
const show = (s: Shown) => {
  pages = new Map(Object.entries(s.pages));
  if (s.named) pages.set(s.named.sentFrom, (res) => res.writeHead(307, { Location: s.named!.sentTo }).end());
  namedPages = s.named?.pages ?? {};
};
const readSample = (s: Shown, options: { limitMs?: number; adapters?: RouterAdapter[] } = {}) => {
  show(s);
  return readRouter("127.0.0.1", { port, named, limitMs: 5000, ...options });
};
const read = (p: Record<string, string | Reply>, options?: Parameters<typeof readSample>[1]) => readSample({ pages: p }, options);
/** Shows only the page about its line, or everything else too */
const showLine = (s: RouterSample, text: string | null, about = false) => {
  const page = text === null ? {} : { [s.line!.page]: text };
  const own = about ? s.pages : {};
  show(s.named ? { pages: own, named: { ...s.named, pages: page } } : { pages: { ...own, ...page } });
  return routerClient("127.0.0.1", port, AbortSignal.timeout(5000), named);
};
const signIn = "<html><title>Sign in</title><form><input type=password></form></html>";

test("every supported router has a sample", () => {
  assert.deepEqual(SAMPLES.map((s) => s.adapter), ADAPTERS);
});

for (const s of SAMPLES) {
  describe(s.adapter.name, () => {
    const only = { adapters: [s.adapter] };

    test("gives its model and how each connected device is linked", async () => {
      const d = await readSample(s, only);
      assert.equal(d?.model, s.model);
      assert.deepEqual(d!.links && Object.fromEntries(d!.links), s.devices);
      assert.equal(d!.estimate, s.devices === null);
      if (d!.estimate) assert.ok(d!.note?.text, "estimates come with a note");
      assert.deepEqual([...new Set(asked)].sort(), [...Object.keys(s.pages).map((p) => `GET ${p}`), ...(s.named ? [`GET ${s.named.sentFrom}`, ...Object.keys(s.named.pages).map((p) => `GET https ${p}`)] : [])].sort(), "the sample has every page it reads, and no more");
    });

    test("leaves other routers alone", async () => {
      assert.equal(await read({}, only), null);
      for (const text of ["", signIn]) assert.equal(await read(Object.fromEntries(Object.keys(s.pages).map((p) => [p, text])), only), null);
      for (const other of SAMPLES) if (other !== s) assert.equal(await readSample(other, only), null, other.adapter.name);
      if (s.named) for (const text of ["", signIn, "[]", "{}"]) assert.equal(await readSample({ ...s, named: { ...s.named, pages: Object.fromEntries(Object.keys(s.named.pages).map((p) => [p, text])) } }, only), null);
    });

    if (s.devices) test("says it couldn't read a list that's missing or has changed", async () => {
      const missing = Object.fromEntries(Object.entries(s.pages).filter(([p]) => !s.devicePages.includes(p)));
      const changed = { ...s.pages, ...Object.fromEntries(s.devicePages.map((p) => [p, signIn])) };
      for (const p of [missing, changed]) {
        const d = await read(p, only);
        assert.equal(d?.model, s.model);
        assert.equal(d?.links, null);
      }
    });

    if (s.devices) test("never gets a device wrong when the list stops partway", async () => {
      for (const part of [0.1, 0.25, 0.4, 0.55, 0.7, 0.85, 0.95]) {
        const cut = Object.fromEntries(s.devicePages.map((p) => [p, s.pages[p]!.slice(0, s.pages[p]!.length * part)]));
        const d = await read({ ...s.pages, ...cut }, only);
        for (const [address, link] of d?.links ?? []) assert.deepEqual(link, s.devices![address], address);
      }
    });

    test("reads its line to the provider, if it says it can, and never from half a page", async () => {
      assert.equal(!!s.line, !!s.adapter.line, "an adapter that reads the line needs a sample of its page");
      if (!s.line) return;
      const { text, reading } = s.line;
      const from = (shown: string | null) => s.adapter.line!.read(showLine(s, shown));
      assert.deepEqual(await from(text), reading);
      for (const none of [null, "", signIn]) assert.equal(await from(none), null);
      for (let part = 0.05; part < 1; part += 0.05) {
        const cut = await from(text.slice(0, text.length * part));
        if (cut) assert.ok(cut.up === reading.up && (cut.errors === null || cut.errors === reading.errors), `cut at ${part}`);
      }
    });

    test("reads its data totals, if it says it can, and never from half a page", async () => {
      assert.equal(!!s.line?.traffic, !!s.adapter.line?.readTraffic, "an adapter that counts data needs a sample of it");
      if (!s.line?.traffic) return;
      const { text, traffic } = s.line;
      const from = (shown: string | null, about = true) => s.adapter.line!.readTraffic!(showLine(s, shown, about));
      assert.deepEqual(await from(text), traffic);
      for (const none of [null, "", signIn]) assert.equal(await from(none), null);
      for (let part = 0.05; part < 1; part += 0.05) {
        const cut = await from(text.slice(0, text.length * part), false);
        if (cut) assert.deepEqual([cut.received, cut.sent], [traffic.received, traffic.sent], `cut at ${part}`);
      }
    });

    test("its sample has only made-up addresses", () => {
      const text = [...Object.values(s.pages), ...Object.values(s.named?.pages ?? {}), s.line?.text].join("\n");
      for (const m of text.match(/\b([0-9a-f]{2}[:-]){5}[0-9a-f]{2}\b/gi) ?? []) assert.match(m, /^00[:-]00[:-]5e[:-]00[:-]53/i, `${m} could be real. Use mac() from sample.ts`);
      for (const ip of text.match(/\b\d{1,3}(\.\d{1,3}){3}\b/g) ?? []) assert.match(ip, /^(192\.0\.2|198\.51\.100|203\.0\.113)\./, `${ip} could be real. Use 192.0.2.x`);
    });
  });
}

test("AT&T BGW320: a Wi-Fi name can't pass for the band or signal", async () => {
  const tricky = entry(mac(2), "on", `Wi-Fi<br />2.4 GHz<br />Type: Home<br />Name: 5 GHz alt="Wi-Fi 5 bars"`);
  const d = await read({ ...attBgw320Sample.pages, "/cgi-bin/devices.ha": tricky });
  assert.deepEqual(d!.links!.get(mac(2)), { type: "wifi", band: "2.4 GHz", strength: null, reading: null });
});

describe("Meraki MX", () => {
  const only = { adapters: [merakiMxSample.adapter] };
  const site = merakiMxSample.named!;
  const line = (page: string) => merakiMxSample.adapter.line!.read(showLine(merakiMxSample, page));

  test("other Meraki devices, and names that aren't Meraki's, are left alone", async () => {
    for (const model of ["MR46", "MS120", "MX", "MX75<b>"]) assert.equal(await readSample({ pages: {}, named: { ...site, pages: { "/index.json": statusPage({ model }) } } }, only), null, model);
    asked = [];
    for (const sentTo of ["https://router.example:8092/", "https://00005e005301.devices.meraki.direct.example/", site.sentTo.replace("https", "http"), "/login.html"]) assert.equal(await readSample({ pages: {}, named: { ...site, sentTo } }, only), null, sentTo);
    assert.ok(!asked.some((a) => a.includes("https")), "nothing was asked at any of them");
  });

  test("its line is up if any internet port works, and each port is listed", async () => {
    const [up, offline, unplugged] = [internetPort("Internet 1", true, true), internetPort("Internet 1", true, false), internetPort("Internet 2", false, false)];
    assert.deepEqual(await line(statusPage({ inet: false, ports: [offline, unplugged] })), { up: false, errors: null, ports: [{ name: "Internet 1", state: "offline" }, { name: "Internet 2", state: "unplugged" }] });
    assert.equal((await line(statusPage({ inet: false, ports: [up] })))!.up, true);
    assert.deepEqual(await line(statusPage({ ports: [null, { name: "Internet 1" }] })), { up: true, errors: null, ports: [] });
    assert.equal(await line(statusPage({ inet: "yes" })), null);
  });
});

test("a page behind a name comes from the router itself, and only if its certificate is for that name", async () => {
  const { name } = merakiMxSample.named!;
  const client = () => routerClient("127.0.0.1", port, AbortSignal.timeout(5000), named);
  namedPages = { "/ok": "Hello" };
  hosts = [];
  assert.equal(await client().getNamed({ name, port: 8092 }, "/ok"), "Hello");
  assert.deepEqual(hosts, [`${name}:8092`]);
  assert.equal(await client().getNamed({ name: "other.example", port: 8092 }, "/ok"), null);
  assert.equal(await routerClient("127.0.0.1", port, AbortSignal.timeout(5000), { ...named, ca: [] as unknown as string }).getNamed({ name, port: 8092 }, "/ok"), null, "a certificate nobody vouches for");
  assert.equal(hosts.length, 1, "nothing was sent to the others");
});

describe("whatever an adapter does", () => {
  const cable: DeviceLink = { type: "ethernet", band: null, strength: null, reading: null };
  const example = (over: Partial<RouterAdapter>): RouterAdapter => ({ name: "Example", detect: async () => "EX-1", readDevices: async () => new Map([[mac(2), cable]]), ...over });
  const quick = { limitMs: 400 };

  test("a mistake in it doesn't stop the scan, and the next adapter still gets a turn", async () => {
    const broken = example({ detect: () => { throw new Error("Oops"); } });
    assert.equal((await read({}, { adapters: [broken, example({})] }))?.links?.size, 1);
    const d = await read({}, { adapters: [example({ readDevices: async () => { throw new Error("Oops"); } })] });
    assert.deepEqual([d?.model, d?.links], ["EX-1", null]);
  });

  test("its note is passed on, and there's none unless it gives one", async () => {
    const note = { tone: "warning", text: "Restart it first." } as const;
    assert.deepEqual((await read({}, { adapters: [example({ note })] }))?.note, note);
    assert.equal((await read({}, { adapters: [example({})] }))?.note, undefined);
  });

  test("one that never finishes is stopped", async () => {
    const stuck = example({ readDevices: () => new Promise(() => {}) });
    assert.equal((await read({}, { ...quick, adapters: [stuck] }))?.links, null);
  });

  test("MAC addresses are made lowercase, and anything else is dropped", async () => {
    const d = await read({}, { adapters: [example({ readDevices: async () => new Map([["00:00:5E:00:53:0A", cable], ["printer", cable]]) })] });
    assert.deepEqual([...d!.links!.keys()], ["00:00:5e:00:53:0a"]);
  });

  test("it only gets whole pages, from the router, once each", async () => {
    const got: (string | null)[] = [];
    const adapter = example({
      detect: async (router) => {
        for (const p of ["/ok", "/ok", "/error", "/cut", "/slow", "/huge", "/moved", "http://192.0.2.99/"]) got.push(await router.get(p, { timeoutMs: 150 }));
        return null;
      },
    });
    await read(
      {
        "/ok": "Hello",
        "/error": (res) => res.writeHead(500).end("No"),
        "/cut": (res) => {
          res.writeHead(200, { "Content-Length": 100 });
          res.write("Half", () => res.destroy());
        },
        "/slow": (res) => void res.write("Half"),
        "/huge": " ".repeat(3_000_001),
        "/moved": (res) => res.writeHead(302, { Location: "/ok" }).end(),
      },
      { adapters: [adapter] },
    );
    assert.deepEqual(got, ["Hello", "Hello", null, null, null, null, null, null]);
    assert.deepEqual(asked, ["/ok", "/error", "/cut", "/slow", "/huge", "/moved"].map((p) => `GET ${p}`));
  });
});

test("a connection is described the way the router gave it", () => {
  const link: DeviceLink = { type: "wifi", band: "5 GHz", strength: "weak", reading: "-80 dBm" };
  const cable: DeviceLink = { type: "ethernet", band: null, strength: null, reading: null };
  assert.deepEqual([link, { ...link, band: null, reading: null }, cable].map(linkText), ["5 GHz · -80 dBm", "Wi-Fi", "Ethernet"]);
  assert.ok(hasWeakSignal(device({ link })));
  assert.ok(!hasWeakSignal(device({ link: cable })) && !hasWeakSignal(device()));
  assert.ok(!hasWeakSignal(device({ link, offline: true })), "an old reading doesn't count");
});

test("signals are saved with each scan, and repeated weak ones are counted", () => {
  setDataDir(tempDir());
  let n = 0;
  const scan = (strength: DeviceLink["strength"], model = true) => {
    const at = new Date(Date.UTC(2026, 0, 1, n++)).toISOString();
    const devices = [device({ mac: ROUTER, isGateway: true }), device({ mac: mac(2), link: strength ? { type: "wifi", band: "5 GHz", strength, reading: "example" } : undefined })];
    store.recordScan(
    stayed,
      { id: `scan-${n}`, networkId: "", startedAt: at, finishedAt: at, durationMs: 1, network: network(model ? { routerDetails: { model: "BGW320-505", readAt: at } } : {}), devices, findings: [], resolvedFindings: [], nmapUsed: false, score: 100 },
      Object.fromEntries(devices.map((d) => [d.mac, { mac: d.mac, firstSeen: at, lastSeen: at, lastIp: d.ip, trusted: false, nickname: null, hostname: null, upnpName: null }])),
      { routerMac: ROUTER, cidr: "192.0.2.0/24", wifiName: null, routerName: null },
    );
    return store.networks[0]!;
  };
  assert.equal(scan(null, false).routerModel, null);
  const { id, routerModel } = scan("weak");
  assert.equal(routerModel, "BGW320-505");
  const weak = () => store.health(id, 24)!.weakSignals;
  assert.deepEqual(weak(), { [mac(2)]: { weak: 1, readings: 1 } });
  assert.deepEqual(store.view(id)!.lastScan!.devices.find((d) => d.mac === mac(2))!.link, { type: "wifi", band: "5 GHz", strength: "weak", reading: "example" });

  for (const s of ["strong", "weak", null, "weak", "fair"] as const) scan(s);
  assert.deepEqual(weak(), { [mac(2)]: { weak: 3, readings: 5 } }, "a scan that couldn't read it doesn't count");
  for (let i = 0; i < 5; i++) scan("strong");
  assert.deepEqual(weak(), {}, "only the last few readings count");
  assert.equal(store.settings.routerDetails, true);
});
