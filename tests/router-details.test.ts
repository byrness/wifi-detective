import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, test } from "node:test";
import { parseDeviceList, parseModel, readRouterDetails } from "../server/scanner/router-details.ts";
import { setDataDir } from "../server/db.ts";
import { store } from "../server/store.ts";
import { hasWeakSignal, linkStrength, linkText } from "../shared/signal.ts";
import type { DeviceLink } from "../shared/types.ts";
import { device, network, ROUTER, tempDir } from "./helpers.ts";

// The layout of an AT&T BGW320's pages, with made-up devices
const row = (heading: string, value: string) => `<tr><th scope="row">${heading}</th><td class="col2">\n${value}\n</td></tr>\n`;
const entry = (mac: string, status: string, connection: string, speed = "") =>
  row("MAC Address", mac) +
  row("IPv4 Address / Name", "192.0.2.20\n / example") +
  row("Status", status) +
  `<tr><th scope="row">Connection Type</th>\n<td class="col2"><pre class="column">${connection}\n</pre></td></tr>\n` +
  `<tr><th scope="row">Connection Speed</th>\n${speed}</td></tr>\n` +
  row("Mesh Client", "No") +
  `<tr><td colspan="2"><hr class="reshr" noshade="noshade" /></td></tr>\n`;
const wifi = (bars: number, band: string, name = "Example") =>
  `Wi-Fi <img src="/images/signal-strength-${bars}-bar.png" alt="Wi-Fi ${bars} bar${bars === 1 ? "" : "s"}" />&nbsp; <br />${band}<br />Type: Home<br />Name: ${name}`;
const mac = (n: number) => `00:00:5e:00:53:${n.toString(16).padStart(2, "0")}`;
const LIST = `<html><body><table>\n${[
  entry(mac(2), "on", wifi(2, "5 GHz Radio-2")),
  entry(mac(3).toUpperCase(), "on", wifi(1, "2.4 GHz")),
  entry(mac(4), "on", "Ethernet LAN-2", '<td class="col2">1000Mbps\tfullduplex\n'),
  entry(mac(5), "off", "Wi-Fi<br />5 GHz<br />Type: Home<br />Name: Example"),
  entry(mac(6), "on", "Wi-Fi<br />5 GHz<br />Type: Home<br />Name: Example"),
].join("")}</table></body></html>`;
const INFO = (model: string) => `<table><tr>\n  <th scope="row">Manufacturer</th>\n  <td class="col2">Example</td></tr>\n<tr><th scope="row">Model Number</th>\n  <td class="col2">${model}</td></tr></table>`;

describe("reading the router's device list", () => {
  test("connected devices have a type, band and bars", () => {
    assert.deepEqual(Object.fromEntries(parseDeviceList(LIST)!), {
      [mac(2)]: { type: "wifi", band: "5 GHz", bars: 2 },
      [mac(3)]: { type: "wifi", band: "2.4 GHz", bars: 1 },
      [mac(4)]: { type: "ethernet", band: null, bars: null },
      [mac(6)]: { type: "wifi", band: "5 GHz", bars: null },
    });
  });

  test("a Wi-Fi name can't pass for the band or signal", () => {
    const tricky = parseDeviceList(entry(mac(2), "on", `Wi-Fi<br />2.4 GHz<br />Type: Home<br />Name: 5 GHz alt="Wi-Fi 5 bars"`))!;
    assert.deepEqual(tricky.get(mac(2)), { type: "wifi", band: "2.4 GHz", bars: null });
  });

  test("a page it doesn't understand counts as not read, but an empty house doesn't", () => {
    for (const html of ["", "<html>Please log in</html>", LIST.replaceAll("Connection Type", "Link"), LIST.replaceAll("Wi-Fi", "Radio").replaceAll("Ethernet", "Cable")])
      assert.equal(parseDeviceList(html), null);
    assert.equal(parseDeviceList(entry(mac(5), "off", "Ethernet LAN-1"))!.size, 0);
  });

  test("only a known model is recognized", () => {
    assert.equal(parseModel(INFO("BGW320-505")), "BGW320-505");
    for (const other of ["EX-3000", "", "BGW320-505<b>"]) assert.equal(parseModel(INFO(other)), null);
  });
});

describe("asking the router", () => {
  let answer: (path: string, res: http.ServerResponse) => void;
  let asked: string[] = [];
  const server = http.createServer((req, res) => {
    asked.push(req.url!);
    answer(req.url!, res);
  });
  let port: number;
  before(() => new Promise<void>((r) => server.listen(0, "127.0.0.1", () => ((port = (server.address() as AddressInfo).port), r()))));
  after(() => server.closeAllConnections());
  after(() => server.close());
  const ask = (a: typeof answer, listTimeoutMs = 2000) => {
    asked = [];
    answer = a;
    return readRouterDetails("127.0.0.1", { port, listTimeoutMs });
  };
  const info = (res: http.ServerResponse) => res.end(INFO("BGW320-505"));

  test("a known router gives its list", async () => {
    const d = await ask((p, res) => (p.includes("sysinfo") ? info(res) : res.end(LIST)));
    assert.equal(d?.model, "BGW320-505");
    assert.equal(d?.links?.size, 4);
  });

  test("any other router is asked for one page and left alone", async () => {
    assert.equal(await ask((_p, res) => res.writeHead(404).end("no")), null);
    assert.equal(await ask((_p, res) => res.end(INFO("EX-3000"))), null);
    assert.deepEqual(asked, ["/cgi-bin/sysinfo.ha"]);
  });

  test("a list that's refused, cut short, too slow or too big is not read", async () => {
    const lists: ((res: http.ServerResponse) => void)[] = [
      (res) => res.writeHead(500).end(),
      (res) => {
        res.writeHead(200, { "Content-Length": LIST.length });
        res.write(LIST.slice(0, 900), () => res.destroy());
      },
      (res) => void res.write(LIST),
      (res) => res.end(LIST + " ".repeat(3_000_001)),
    ];
    for (const list of lists) {
      const d = await ask((p, res) => (p.includes("sysinfo") ? info(res) : list(res)), 400);
      assert.equal(d?.model, "BGW320-505");
      assert.equal(d?.links, null);
    }
  });
});

test("bars become strong, fair or weak", () => {
  const link = (bars: number | null): DeviceLink => ({ type: "wifi", band: "5 GHz", bars });
  assert.deepEqual([0, 1, 2, 3, 4, 5, null].map((b) => linkStrength(link(b))), ["weak", "weak", "weak", "fair", "strong", "strong", null]);
  const cable: DeviceLink = { type: "ethernet", band: null, bars: null };
  assert.equal(linkStrength(cable), null);
  assert.equal(linkStrength(undefined), null);
  assert.deepEqual([linkText(link(2)), linkText(link(null)), linkText(cable)], ["5 GHz · 2 of 5 bars", "5 GHz", "Ethernet"]);
  assert.ok(hasWeakSignal(device({ link: link(1) })));
  assert.ok(!hasWeakSignal(device({ link: link(1), offline: true })), "an old reading doesn't count");
});

test("signals are saved with each scan, and repeated weak ones are counted", () => {
  setDataDir(tempDir());
  let n = 0;
  const scan = (bars: number | null, model = true) => {
    const at = new Date(Date.UTC(2026, 0, 1, n++)).toISOString();
    const devices = [device({ mac: ROUTER, isGateway: true }), device({ mac: mac(2), link: bars === null ? undefined : { type: "wifi", band: "5 GHz", bars } })];
    store.recordScan(
      { id: `scan-${n}`, networkId: "", startedAt: at, finishedAt: at, durationMs: 1, network: network(model ? { routerDetails: { model: "BGW320-505", readAt: at } } : {}), devices, findings: [], resolvedFindings: [], nmapUsed: false, score: 100 },
      Object.fromEntries(devices.map((d) => [d.mac, { mac: d.mac, firstSeen: at, lastSeen: at, lastIp: d.ip, trusted: false, nickname: null, hostname: null, upnpName: null }])),
      { routerMac: ROUTER, cidr: "192.0.2.0/24", wifiName: null, routerName: null },
    );
    return store.networks[0]!;
  };
  assert.equal(scan(null, false).routerModel, null);
  const { id, routerModel } = scan(2);
  assert.equal(routerModel, "BGW320-505");
  const weak = () => store.health(id, 24)!.weakSignals;
  assert.deepEqual(weak(), { [mac(2)]: { weak: 1, readings: 1 } });
  assert.deepEqual(store.view(id)!.lastScan!.devices.find((d) => d.mac === mac(2))!.link, { type: "wifi", band: "5 GHz", bars: 2 });

  for (const bars of [4, 1, null, 2, 3]) scan(bars);
  assert.deepEqual(weak(), { [mac(2)]: { weak: 3, readings: 5 } }, "a scan that couldn't read it doesn't count");
  for (const bars of [4, 4, 4, 4, 4]) scan(bars);
  assert.deepEqual(weak(), {}, "only the last few readings count");
  assert.equal(store.settings.routerDetails, true);
});
