import assert from "node:assert/strict";
import { after, describe, test } from "node:test";
import { closeDb, setDataDir } from "../server/db.ts";
import { analyze } from "../server/scanner/analyze.ts";
import { findQuiet, parseLastReplies, type LastReply, type Suspect } from "../server/scanner/quiet.ts";
import { store } from "../server/store.ts";
import type { Device } from "../shared/types.ts";
import { device, network, ports, PRINTER, ROUTER, tempDir, stayed } from "./helpers.ts";

const IP = "192.0.2.2";

test("reads how long ago each device answered", () => {
  const out = `Neighbor                Linklayer Address Expire(O) Expire(I)          Netif Refs Prbs
192.0.2.1               0:0:5e:0:53:1     2m20s     1m48s              en0    1
192.0.2.2               0:0:5e:0:53:2     expired   expired            en0    1
192.0.2.3               (incomplete)      (none)    (none)             en0
192.0.2.4               0:0:5e:0:53:4     (none)    (none)             en0
192.0.2.5               0:0:5e:0:53:5     1m        1m                 en1    1
192.0.2.6               0:0:5e:0:53:6     59s       expired            en0    1
`;
  assert.deepEqual([...parseLastReplies(out, "en0")!], [
    ["192.0.2.1", { mac: ROUTER, ago: 32 }],
    ["192.0.2.2", { mac: PRINTER, ago: null }],
    ["192.0.2.4", { mac: "00:00:5e:00:53:04", ago: 0 }],
    ["192.0.2.6", { mac: "00:00:5e:00:53:06", ago: null }],
  ]);
  assert.equal(parseLastReplies("? (192.0.2.1) at 0:0:5e:0:53:1 on en0 ifscope [ethernet]\n", "en0"), null);
});

describe("telling quiet devices from ones that left", () => {
  const suspect = (over: Partial<Suspect> = {}): Suspect => ({ mac: PRINTER, ips: [IP], answersPings: true, ...over });
  /** Checks one device 30 seconds into a scan. Each try has a ping reply or not, and what macOS remembers. */
  async function check(d: Suspect, tries: { ping?: boolean; reply?: Partial<LastReply> | "none" | "unreadable" }[]) {
    let n = 0;
    const quiet = await findQuiet(
      [d],
      Date.now() - 30_000,
      async () => new Map(tries[n]!.ping ? [[IP, 64]] : []),
      async () => {
        const r = tries[n++]!.reply ?? {};
        return r === "unreadable" ? null : new Map(r === "none" ? [] : [[IP, { mac: PRINTER, ago: null, ...r }]]);
      },
      0,
    );
    return { quiet: quiet.has(PRINTER), tries: n };
  }

  test("one that never answers is quiet, after three tries", async () => {
    assert.deepEqual(await check(suspect(), [{}, {}, {}]), { quiet: true, tries: 3 });
    assert.deepEqual(await check(suspect(), [{ reply: "none" }, { reply: "none" }, { reply: "none" }]), { quiet: true, tries: 3 });
  });
  test("one that wakes up in time isn't", async () => {
    assert.deepEqual(await check(suspect(), [{}, { ping: true }]), { quiet: false, tries: 2 });
  });
  test("one that ignores pings but answered ARP during the scan isn't", async () => {
    assert.deepEqual(await check(suspect({ answersPings: false }), [{ reply: { ago: 20 } }]), { quiet: false, tries: 1 });
  });
  test("one that answered only before the scan is quiet if it usually answers pings", async () => {
    const before = { reply: { ago: 90 } };
    assert.equal((await check(suspect(), [before, before, before])).quiet, true);
    assert.equal((await check(suspect({ answersPings: false }), [before])).quiet, false);
  });
  test("an address another device has taken over doesn't count", async () => {
    const taken = { reply: { mac: ROUTER, ago: 1 } };
    assert.equal((await check(suspect(), [taken, taken, taken])).quiet, true);
  });
  test("nothing is called quiet if macOS doesn't say when devices answered", async () => {
    assert.equal((await check(suspect(), [{ reply: "unreadable" }])).quiet, false);
  });
});

test("a device that may be offline keeps its details and when it last answered", async (t) => {
  setDataDir(tempDir());
  after(closeDb);
  store.init();
  const at = (n: number) => new Date(Date.now() - (10 - n) * 3_600_000).toISOString();
  const times = [0, 1, 2, 3, 4].map(at);
  const identity = { routerMac: ROUTER, cidr: network().cidr, wifiName: null, routerName: null };
  const record = (n: number, seen: Device[]) => {
    const known = store.knownOn(identity);
    const now = times[n]!;
    const devices = seen.map((d) => ({ ...d, lastSeen: d.mayBeOffline ? (known[d.mac]?.lastSeen ?? now) : now }));
    const net = network();
    store.recordScan(
    stayed,
      { id: `scan-${n}`, networkId: "", startedAt: now, finishedAt: now, durationMs: 1, network: net, devices, resolvedFindings: [], nmapUsed: false, ...analyze([], net, devices, n > 0) },
      Object.fromEntries(devices.map((d) => [d.mac, { mac: d.mac, firstSeen: now, lastSeen: d.lastSeen, lastIp: d.ip, trusted: false, nickname: null }])),
      identity,
    );
    return store.lastScan!;
  };
  const router = device({ mac: ROUTER, ip: "192.0.2.1", isGateway: true });
  const silent = device({ ttl: null, mayBeOffline: true });

  record(0, [router, device({ openPorts: ports(631), link: { type: "wifi", band: null, strength: "weak", reading: null } })]);

  await t.test("in the main list", () => {
    for (const n of [1, 2]) {
      const s = record(n, [router, silent]);
      const d = s.devices.find((x) => x.mac === PRINTER)!;
      assert.deepEqual([d.mayBeOffline, d.lastSeen, d.openPorts.map((p) => p.port), d.link], [true, times[0], [631], undefined]);
      assert.deepEqual(s.offlineDevices, []);
    }
    assert.ok(!s0(ROUTER).mayBeOffline);
  });
  await t.test("in its timeline, without a made-up closed port", () => {
    const line = store.timeline(store.lastScan!.networkId, PRINTER)!;
    assert.deepEqual(line.scans.map((x) => x.seen), [true, false, false]);
    assert.deepEqual(line.events, []);
  });
  await t.test("without counting as not answering pings", () => {
    assert.ok(store.answerPings().has(PRINTER));
  });
  await t.test("once it's gone offline", () => {
    const [d] = record(3, [router]).offlineDevices;
    assert.deepEqual([d!.mac, d!.offline, d!.mayBeOffline, d!.lastSeen, d!.openPorts.length], [PRINTER, true, undefined, times[0], 1]);
  });
  await t.test("until it answers again", () => {
    record(4, [router, device()]);
    assert.deepEqual([s0(PRINTER).mayBeOffline, s0(PRINTER).lastSeen], [undefined, times[4]]);
  });

  function s0(mac: string) {
    return store.lastScan!.devices.find((d) => d.mac === mac)!;
  }
});
