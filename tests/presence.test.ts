import assert from "node:assert/strict";
import { after, before, beforeEach, describe, test } from "node:test";
import { startServer, type RunningServer } from "../server/app.ts";
import { watchConnection } from "../server/current-network.ts";
import { alertsFor, checkPresence } from "../server/jobs/presence.ts";
import { live } from "../server/live.ts";
import { LocalNetworkBlockedError } from "../server/scanner/access.ts";
import { whoAnswered } from "../server/scanner/presence.ts";
import { describeMovements, presenceDue, type NamedMovement, type News } from "../server/schedule.ts";
import { store } from "../server/store.ts";
import type { Visit } from "../shared/types.ts";
import { resetMac } from "./fake-mac.ts";
import { device, finding, network, on, PRINTER, ROUTER, stayed, tempDir } from "./helpers.ts";

const MINUTE = 60_000;
const PHONE = "02:00:5e:00:53:07";
/** Only used below, so nothing else has given it a name */
const VISITOR = "02:00:5e:00:53:08";
const OTHER_ROUTER = "00:00:5e:00:53:99";
const START = Date.parse("2026-03-01T12:00:00Z");
const news: News[] = [];
let server: RunningServer;
let networks = 0;

/** Saves a scan of a network, and returns the network's ID */
function scanned(routerMac: string, macs: string[], at = START - 60 * MINUTE, findings = [] as ReturnType<typeof finding>[]) {
  const iso = new Date(at).toISOString();
  const identity = { routerMac, cidr: "192.0.2.0/24", wifiName: null, routerName: "Example" };
  const known = store.knownOn(identity);
  const devices = macs.map((mac) => device({ mac, firstSeen: known[mac]?.seenHere ? known[mac].firstSeen : iso, lastSeen: iso, isNew: !known[mac]?.seenHere }));
  store.recordScan(
    stayed,
    { id: `scan-${routerMac}-${at}`, networkId: "", startedAt: iso, finishedAt: iso, durationMs: 1, network: network(), devices, findings, resolvedFindings: [], nmapUsed: false, score: 100 },
    Object.fromEntries(devices.map((d) => [d.mac, { ...d, lastIp: d.ip }])),
    identity,
  );
  return store.networks.find((n) => n.routerMac === routerMac)!.id;
}
const fresh = (macs = [PRINTER]) => {
  const id = scanned(`00:00:5e:00:54:${String(++networks).padStart(2, "0")}`, macs);
  store.setPresence(id, { minutes: 1 });
  return id;
};
/** Checks once a minute, from one minute to another, and says who came and went */
const checks = (id: string, from: number, to: number, macs: string[], unsure: string[] = []) => {
  const out: string[] = [];
  for (let m = from; m <= to; m++) {
    const at = START + m * MINUTE;
    for (const x of store.savePresence(on(id), { at, heard: new Map(macs.map((mac) => [mac, at])), unsure: new Set(unsure) })) out.push(`${m} ${x.mac === PHONE ? "phone" : "printer"} ${x.type}`);
  }
  return out;
};
const visits = (id: string, mac = PHONE) => {
  const minute = (iso: string) => (Date.parse(iso) - START) / MINUTE;
  return store.timeline(id, mac)!.visits.map((v: Visit) => [minute(v.startedAt), v.sawArrival, minute(v.lastAt), v.state]);
};

before(async () => {
  resetMac();
  const dir = tempDir();
  const vault = { encrypt: async (s: string) => s, decrypt: async (s: string) => s };
  server = await startServer({ port: 0, accessKey: null, dataDir: dir, distDir: `${dir}/none`, desktop: { onState() {}, onNews: (n) => news.push(n), vault } });
});
after(() => server.close());
beforeEach(() => {
  resetMac();
  news.length = 0;
});

describe("coming and going", () => {
  test("who's there as checks begin hasn't just joined, even if it was napping", () => {
    const id = fresh([PRINTER, PHONE]);
    assert.deepEqual(checks(id, 0, 5, [PRINTER]), []);
    assert.deepEqual(checks(id, 6, 30, [PRINTER, PHONE]), []);
    assert.deepEqual(visits(id), [[6, false, 30, "here"]]);
  });

  test("a visit has a start and an end, and the end is when it last answered", () => {
    const id = fresh([PRINTER, PHONE]);
    checks(id, 0, 20, [PRINTER]);
    assert.deepEqual(checks(id, 21, 50, [PRINTER, PHONE]), ["21 phone joined"]);
    assert.deepEqual(checks(id, 51, 90, [PRINTER]), ["65 phone left"]);
    assert.deepEqual(visits(id), [[21, true, 50, "left"]]);
  });

  test("a nap isn't leaving", () => {
    const id = fresh([PRINTER, PHONE]);
    checks(id, 0, 20, [PRINTER]);
    checks(id, 21, 30, [PRINTER, PHONE]);
    assert.deepEqual([...checks(id, 31, 44, [PRINTER]), ...checks(id, 45, 50, [PRINTER, PHONE])], []);
    assert.deepEqual(visits(id), [[21, true, 50, "here"]]);
  });

  test("the wait can be longer", () => {
    const id = fresh([PRINTER, PHONE]);
    store.setPresence(id, { goneMinutes: 60 });
    checks(id, 0, 0, [PRINTER, PHONE]);
    assert.deepEqual(checks(id, 1, 100, [PRINTER]), ["60 phone left"]);
  });

  test("a device that can't be told either way stays", () => {
    const id = fresh([PRINTER, PHONE]);
    checks(id, 0, 0, [PRINTER, PHONE]);
    assert.deepEqual(checks(id, 1, 60, [PRINTER], [PHONE]), []);
    assert.deepEqual(checks(id, 61, 64, [PRINTER]), ["63 phone left"], "then three checks have to miss it");
  });

  test("nothing is guessed about a gap in the checks", () => {
    const id = fresh([PRINTER, PHONE]);
    checks(id, 0, 10, [PRINTER, PHONE]);
    // Asleep for hours. The phone went at some point, and the printer may have been there throughout
    assert.deepEqual(checks(id, 300, 340, [PRINTER]), []);
    assert.deepEqual(visits(id), [[0, false, 10, "unknown"]]);
    assert.deepEqual(visits(id, PRINTER), [[300, false, 340, "here"], [0, false, 10, "unknown"]]);
    assert.deepEqual(checks(id, 341, 341, [PRINTER, PHONE]), ["341 phone joined"]);
  });

  test("one that came during a gap joined, at a time nobody knows", () => {
    const id = fresh([PRINTER, PHONE]);
    checks(id, 0, 0, [PRINTER, PHONE]);
    checks(id, 1, 40, [PRINTER]);
    assert.deepEqual(checks(id, 300, 300, [PRINTER, PHONE]), ["300 phone joined"]);
    assert.deepEqual(visits(id)[0], [300, false, 300, "here"]);
  });

  test("turning checks off and on starts afresh", () => {
    const id = fresh([PRINTER, PHONE]);
    checks(id, 0, 30, [PRINTER]);
    store.setPresence(id, { minutes: 0 });
    store.setPresence(id, { minutes: 2 });
    assert.deepEqual(checks(id, 31, 31, [PRINTER, PHONE]), []);
    assert.deepEqual(visits(id, PRINTER).map((v) => v[3]), ["here", "unknown"]);
  });

  test("deleting a network deletes its visits", () => {
    const id = fresh();
    checks(id, 0, 1, [PRINTER]);
    store.forgetNetwork(id);
    assert.equal(store.timeline(id, PRINTER), null);
  });
});

describe("telling who answered", () => {
  const at = START;
  const check = (over: Partial<Parameters<typeof whoAnswered>[0]>, usually: string[] = [], previousAt = at - 2 * MINUTE) => {
    const { heard, unsure } = whoAnswered({ at, readAt: at + 10_000, arp: [{ ip: "192.0.2.7", mac: PHONE }], pinged: new Set(), last: new Map(), ...over }, new Set(usually), previousAt);
    return heard.has(PHONE) ? "here" : unsure.has(PHONE) ? "unsure" : "silent";
  };
  const ago = (seconds: number | null, mac = PHONE) => ({ last: new Map([["192.0.2.7", { mac, ago: seconds }]]) });
  test("a ping is enough", () => assert.equal(check({ pinged: new Set(["192.0.2.7"]) }), "here"));
  test("so is any answer since the last check", () => assert.equal(check(ago(100)), "here"));
  test("an old answer is silence from a device that answers pings", () => assert.equal(check(ago(600), [PHONE]), "silent"));
  test("and says nothing about one that doesn't", () => assert.equal(check(ago(600)), "unsure"));
  test("macOS has given up on it", () => assert.equal(check(ago(null)), "silent"));
  test("another device has its address now", () => assert.equal(check(ago(1, PRINTER)), "silent"));
  test("a version of macOS that doesn't say when", () => assert.deepEqual([check({ last: null }), check({ last: null }, [PHONE])], ["unsure", "silent"]));
  test("after a long gap, an old answer isn't a new one", () => assert.equal(check(ago(3000), [], 0), "unsure"));
});

test("checks are due as often as they're set", () => {
  const due = (minutes: 0 | 1 | 2 | 5, since: number) => presenceDue({ minutes, attemptedAt: START - since * 1000, now: START });
  assert.deepEqual([due(0, 9999), due(1, 60), due(2, 60), due(2, 119), due(5, 240), due(5, 300)], [false, true, false, true, false, true]);
});

describe("what an alert says", () => {
  const joined: NamedMovement = { type: "joined", mac: PHONE, name: "Example phone", scanned: true, startedAt: new Date(START).toISOString(), sawArrival: true, lastAt: new Date(START).toISOString(), before: new Date(START - 9 * 1440 * MINUTE).toISOString() };
  const say = (...m: Partial<NamedMovement>[]) => describeMovements(m.map((x) => ({ ...joined, ...x })), "Home", START);
  test("a join says when, and how long it's been", () => {
    const n = say({})!;
    assert.equal(n.title, "Example phone joined Home");
    assert.match(n.body, /^Joined at \d+:\d\d.*\. Last here about 9 days ago\.$/);
    assert.equal(n.device, PHONE);
  });
  test("one nobody saw arrive doesn't claim a time", () => assert.match(say({ sawArrival: false })!.body, /^It joined while your Mac wasn’t checking\./));
  test("a device no scan has found can't be opened", () => {
    const n = say({ before: null, scanned: false })!;
    assert.match(n.body, /hasn’t been seen here before\. Scan to find out more/);
    assert.equal(n.device, undefined);
  });
  test("a leave says how long it stayed, if that's known", () => {
    const left = { type: "left" as const, lastAt: new Date(START + 118 * MINUTE).toISOString() };
    assert.match(say(left)!.body, /^Last seen at .*, after about 2 hours\.$/);
    assert.doesNotMatch(say({ ...left, sawArrival: false })!.body, /after/);
  });
  test("several share one alert", () => {
    const n = say({}, {}, { type: "left" }, {})!;
    assert.equal(n.title, "4 devices came or went on Home");
    assert.match(n.body, /and 1 more$/);
  });
  test("nothing is nothing", () => assert.equal(say(), null));
});

describe("settings", () => {
  const patch = async (path: string, body: unknown) => (await fetch(`${server.url}/api/${path}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).status;
  const presence = (id: string) => store.networks.find((n) => n.id === id)!.presence;

  test("are off until someone turns them on", () => {
    const id = scanned("00:00:5e:00:53:55", [PRINTER]);
    assert.deepEqual(presence(id), { minutes: 0, notify: "off", goneMinutes: 15 });
  });
  test("turning on an alert turns on checks, on that network only", async () => {
    const [a, b, c] = [scanned("00:00:5e:00:53:56", [PRINTER]), scanned("00:00:5e:00:53:57", [PRINTER]), scanned("00:00:5e:00:53:58", [PRINTER])];
    assert.equal(await patch(`networks/${a}`, { presence: { notify: "joins" } }), 200);
    assert.equal(await patch(`devices/${PRINTER}`, { notify: "both", networkId: b }), 200);
    assert.deepEqual([a, b, c].map((id) => presence(id).minutes), [2, 2, 0]);
    assert.equal(await patch(`networks/${a}`, { presence: { minutes: 0 } }), 200);
    assert.deepEqual(presence(a), { minutes: 0, notify: "joins", goneMinutes: 15 }, "the choice is kept");
  });
  test("refuse anything else", async () => {
    const id = scanned("00:00:5e:00:53:59", [PRINTER]);
    for (const bad of [null, 5, { minutes: 3 }, { minutes: "2" }, { goneMinutes: 5 }, { notify: "always" }]) assert.equal(await patch(`networks/${id}`, { presence: bad }), 400, JSON.stringify(bad));
    assert.equal(await patch(`devices/${PRINTER}`, { notify: "always", networkId: id }), 400);
    const { desktop } = live;
    live.desktop = null;
    try {
      assert.equal(await patch(`networks/${id}`, { presence: { notify: "joins" } }), 400, "alerts need the Mac app");
      assert.equal(await patch(`devices/${PRINTER}`, { notify: "joins", networkId: id }), 400);
      assert.equal(await patch(`networks/${id}`, { presence: { minutes: 1 } }), 200);
    } finally {
      live.desktop = desktop;
    }
  });
  test("a device's own choice comes first, then trust, then the network's", () => {
    const n = { ...store.networks[0]!, presence: { minutes: 2, notify: "joins", goneMinutes: 15 } as const };
    const k = { mac: PHONE, firstSeen: "", lastSeen: "", lastIp: "", nickname: null, trusted: false, seenHere: true };
    assert.deepEqual(
      [alertsFor(n, undefined), alertsFor(n, k), alertsFor(n, { ...k, trusted: true }), alertsFor(n, { ...k, trusted: true, notify: "leaves" }), alertsFor(n, { ...k, notify: "off" })],
      ["joins", "joins", "off", "leaves", "off"],
    );
  });
});

describe("a check", () => {
  let home: string;
  /** Runs a check now that finds these devices, as if the last one was `ago` minutes back */
  const run = async (macs: string[]) => {
    store.setPresence(home, { minutes: 0 });
    store.setPresence(home, { minutes: 1 });
    const now = Date.now();
    for (let m = 30; m >= 1; m--) store.savePresence(on(home), { at: now - m * MINUTE, heard: new Map([[PRINTER, now - m * MINUTE]]), unsure: new Set() });
    // Moving away and back lets it run again without waiting a minute
    process.env.FAKE_ROUTER = OTHER_ROUTER;
    await watchConnection();
    store.setPresence(away, { minutes: 1 });
    await checkPresence(async () => ({ at: Date.now(), heard: new Map(), unsure: new Set() }));
    process.env.FAKE_ROUTER = ROUTER;
    await watchConnection();
    await checkPresence(async () => ({ at: Date.now(), heard: new Map([PRINTER, ...macs].map((m) => [m, Date.now()])), unsure: new Set() }));
  };
  let away: string;
  before(() => {
    away = scanned(OTHER_ROUTER, [PRINTER], Date.now() - 90 * MINUTE);
    home = scanned(ROUTER, [PRINTER], Date.now() - 90 * MINUTE);
  });

  test("tells you about a device you haven't trusted, once, and a scan doesn't say it again", async () => {
    store.setPresence(home, { notify: "joins" });
    await run([VISITOR]);
    assert.equal(news.length, 1);
    assert.match(news[0]!.title, /^Unknown device with a private address joined /);
    scanned(ROUTER, [PRINTER, VISITOR], Date.now(), [finding("medium", { id: `device-new:${VISITOR}`, category: "device", deviceMac: VISITOR })]);
    assert.ok(store.lastScan!.findings.some((f) => f.id === `device-new:${VISITOR}` && f.isNew), "it's still listed");
    assert.deepEqual(store.news(home), []);
  });

  test("says nothing when notifications are off, or it's trusted", async () => {
    store.updateSettings({ notifications: false });
    await run([VISITOR]);
    store.updateSettings({ notifications: true });
    assert.equal(news.length, 0);
    assert.equal(store.timeline(home, VISITOR)!.visits[0]!.state, "here", "the visit is still noted");
    store.updateDevice(VISITOR, { trusted: true }, home);
    await run([VISITOR]);
    assert.equal(news.length, 0);
    store.updateDevice(VISITOR, { notify: "joins" }, home);
    await run([VISITOR]);
    assert.equal(news.length, 1);
  });

  test("isn't saved if the Mac moved while it ran", async () => {
    await run([]);
    const before = store.presenceCheckedAt(home);
    process.env.FAKE_ROUTER = OTHER_ROUTER;
    await watchConnection();
    await checkPresence(async () => ({ at: Date.now(), heard: new Map(), unsure: new Set() })).catch(() => {});
    process.env.FAKE_ROUTER = ROUTER;
    await watchConnection();
    await assert.rejects(
      checkPresence(async () => {
        process.env.FAKE_ROUTER = OTHER_ROUTER;
        return { at: Date.now(), heard: new Map([[VISITOR, Date.now()]]), unsure: new Set() };
      }),
      /network changed/,
    );
    assert.equal(store.presenceCheckedAt(home), before);
  });

  test("that macOS blocked says so, and nobody left", async () => {
    await run([]);
    process.env.FAKE_ROUTER = OTHER_ROUTER;
    await watchConnection();
    const checked = store.presenceCheckedAt(away);
    live.networkBlocked = false;
    await checkPresence(async () => {
      throw new LocalNetworkBlockedError();
    });
    // It's only tried again once it's due, so whether it ran shows in what it left behind
    assert.equal(store.presenceCheckedAt(away), checked);
    assert.equal(live.networkBlocked, true);
    live.networkBlocked = false;
  });
});
