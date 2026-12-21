import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { analyze, arpAnomalies, deviceRiskScore, scoreFindings } from "../server/scanner/analyze.ts";
import type { Device, NetworkInfo } from "../shared/types.ts";
import { device, finding, network, ports, PRINTER, ROUTER, wifi } from "./helpers.ts";

const run = (net: Partial<NetworkInfo>, devices: Device[] = [], hasPriorScan = true) => {
  const { findings, score } = analyze([], network(net), devices, hasPriorScan);
  return { ids: findings.map((f) => f.id), severities: findings.map((f) => f.severity), score };
};

describe("score", () => {
  test("starts at 100 and loses points by severity", () => {
    assert.equal(scoreFindings([]), 100);
    const cost = (["critical", "high", "medium", "low", "info"] as const).map((s) => 100 - scoreFindings([finding(s)]));
    assert.deepEqual(cost, [30, 15, 7, 2, 0]);
    assert.equal(scoreFindings([finding("high"), finding("medium"), finding("low")]), 76);
  });

  test("never goes below 0", () => {
    assert.equal(scoreFindings(Array.from({ length: 5 }, () => finding("critical"))), 0);
  });

  test("a device's risk counts only its own findings", () => {
    const list = [finding("high", { deviceMac: PRINTER }), finding("low", { deviceMac: PRINTER }), finding("critical", { deviceMac: ROUTER }), finding("critical")];
    assert.equal(deviceRiskScore(PRINTER, list), 17);
  });

  test("an ordinary network has nothing to report", () => {
    assert.deepEqual(run({ wifi: wifi("WPA3 Personal") }, [device()]), { ids: [], severities: [], score: 100 });
  });

  test("findings passed in count toward the score, and the worst come first", () => {
    const { findings, score } = analyze([finding("low"), finding("critical")], network(), [device({ openPorts: ports(23) })], true);
    assert.deepEqual(findings.map((f) => f.severity), ["critical", "high", "low"]);
    assert.equal(score, 53);
  });
});

describe("Wi-Fi security", () => {
  for (const [security, id, score] of [
    ["None", "wifi:open", 70],
    ["Open", "wifi:open", 70],
    ["WEP", "wifi:wep", 70],
    ["WPA Personal", "wifi:wpa1", 85],
    ["WPA2 Personal", "wifi:wpa2", 100],
  ] as const) {
    test(security, () => {
      const r = run({ wifi: wifi(security) });
      assert.deepEqual([r.ids, r.score], [[id], score]);
    });
  }

  for (const security of ["WPA3 Personal", "WPA2/WPA3 Personal"]) {
    test(`${security} is fine`, () => assert.deepEqual(run({ wifi: wifi(security) }).ids, []));
  }

  test("isn't judged when the Mac uses a cable", () => {
    assert.deepEqual(run({ wifi: wifi("None", { connected: false }) }).ids, []);
  });
});

describe("devices", () => {
  test("risky open ports", () => {
    const r = run({}, [device({ openPorts: ports(23, 80, 554) })]);
    assert.deepEqual([r.ids, r.score], [[`port:${PRINTER}:23`, `port:${PRINTER}:554`], 83]);
  });

  test("this Mac isn't checked", () => {
    assert.deepEqual(run({}, [device({ isSelf: true, openPorts: ports(23) })]).ids, []);
  });

  test("a new device is flagged only when there's an earlier scan and it isn't trusted", () => {
    const d = device({ isNew: true });
    assert.deepEqual(run({}, [d]).ids, [`device-new:${PRINTER}`]);
    assert.deepEqual(run({}, [d], false).ids, []);
    assert.deepEqual(run({}, [{ ...d, trusted: true }]).ids, []);
  });

  test("an unidentified device is flagged unless it uses a private address", () => {
    const d = device({ vendor: null, hostname: null });
    assert.deepEqual(run({}, [d]).ids, [`device-unidentified:${PRINTER}`]);
    assert.deepEqual(run({}, [{ ...d, randomizedMac: true }]).ids, []);
  });

  test("trusting a device doesn't hide its risky ports", () => {
    assert.deepEqual(run({}, [device({ trusted: true, openPorts: ports(23) })]).ids, [`port:${PRINTER}:23`]);
  });

  test("router checks", () => {
    const router = device({ mac: ROUTER, isGateway: true, upnp: { igd: true } });
    assert.deepEqual(run({}, [{ ...router, openPorts: ports(80) }]).ids, [`upnp-igd:${ROUTER}`, `router-http:${ROUTER}`]);
    assert.deepEqual(run({}, [{ ...router, upnp: undefined, openPorts: ports(80, 443) }]).ids, []);
  });
});

describe("one device answering for several addresses", () => {
  const arp = [
    { ip: "192.0.2.1", mac: ROUTER },
    { ip: "192.0.2.9", mac: ROUTER },
    { ip: "192.0.2.2", mac: PRINTER },
  ];
  test("is serious when one of them is the router's", () => {
    assert.deepEqual(arpAnomalies(arp, "192.0.2.1", null).map((f) => [f.id, f.severity]), [[`arp:${ROUTER}`, "high"]]);
  });
  test("is minor otherwise, and ignored for this Mac", () => {
    assert.deepEqual(arpAnomalies(arp, "192.0.2.254", null).map((f) => f.severity), ["low"]);
    assert.deepEqual(arpAnomalies(arp, "192.0.2.1", ROUTER), []);
  });
});
