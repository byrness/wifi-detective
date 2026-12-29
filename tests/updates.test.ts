import assert from "node:assert/strict";
import { after, before, beforeEach, describe, test } from "node:test";
import { startServer, type RunningServer } from "../server/app.ts";
import { live } from "../server/live.ts";
import { updateCheckDue, type News } from "../server/schedule.ts";
import { checkForUpdate, isNewer, readVersion } from "../server/updates.ts";
import type { AppState } from "../shared/types.ts";
import { tempDir } from "./helpers.ts";

test("versions are compared as numbers", () => {
  const newer = [["0.10.0", "0.9.0"], ["1.0.0", "0.9.9"], ["0.5.1", "0.5.0"], ["0.5.0", "0.5.0"], ["0.5.0", "0.5.1"], ["0.9.9", "1.0.0"]].map(([a, b]) => isNewer(a!, b!));
  assert.deepEqual(newer, [true, true, true, false, false, false]);
});

test("an update file without a proper version is refused", () => {
  assert.equal(readVersion({ currentRelease: "1.2.3" }), "1.2.3");
  for (const bad of [null, {}, "1.2.3", { currentRelease: 1 }, { currentRelease: "1.2" }, { currentRelease: "1.2.3/../../evil" }]) assert.throws(() => readVersion(bad));
});

test("checks happen daily, and hourly after a failure", () => {
  const now = Date.parse("2026-03-01T12:00:00Z");
  const due = (hours: number, failed = false) => updateCheckDue({ attemptedAt: now - hours * 3_600_000, failed, now });
  assert.deepEqual([due(23), due(24), due(0.5, true), due(1, true)], [false, true, false, true]);
  assert.equal(updateCheckDue({ attemptedAt: 0, failed: false, now }), true);
});

describe("updating", () => {
  let server: RunningServer;
  const dir = tempDir();
  const news: News[] = [];
  // Stands in for GitHub and Electron's updater
  let latest: () => Promise<unknown>;
  let download: () => Promise<void>;
  let restarts = 0;
  const vault = { encrypt: async (s: string) => s, decrypt: async (s: string) => s };
  before(async () => {
    latest = async () => ({ currentRelease: "1.0.0" });
    const updater = { version: "1.0.0", latest: () => latest(), download: () => download(), restart: () => { restarts++; } };
    server = await startServer({ port: 0, accessKey: null, dataDir: dir, distDir: `${dir}/dist`, demo: true, desktop: { onState() {}, onNews: (n) => news.push(n), vault, updater } });
  });
  after(() => server.close());
  beforeEach(() => {
    Object.assign(live.update!, { latest: null, checking: false, stage: null, problem: null });
    live.scanning = false;
    news.length = 0;
    restarts = 0;
    latest = async () => ({ currentRelease: "1.1.0" });
    download = async () => {};
  });
  const post = async (step: string) => (await fetch(`${server.url}/api/update/${step}`, { method: "POST" })).status;
  const update = async () => ((await (await fetch(`${server.url}/api/state`)).json()) as AppState).desktop!.update!;

  test("a new version is offered, downloaded when asked, then installed", async () => {
    let finish = () => {};
    download = () => new Promise((resolve) => (finish = resolve));
    assert.equal(await post("download"), 409); // nothing found yet
    assert.equal(await post("check"), 200);
    assert.deepEqual([(await update()).latest, (await update()).stage], ["1.1.0", null]);
    assert.equal(await post("restart"), 409);
    assert.equal(await post("download"), 200);
    assert.equal((await update()).stage, "downloading");
    assert.equal(await post("download"), 409); // a second request mustn't download it twice
    finish();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal((await update()).stage, "ready");
    assert.equal(await post("restart"), 200);
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(restarts, 1);
  });

  test("the same or an older version isn't offered", async () => {
    for (const currentRelease of ["1.0.0", "0.9.0"]) {
      latest = async () => ({ currentRelease });
      await post("check");
      assert.equal((await update()).latest, null);
    }
  });

  test("restarting waits for a scan", async () => {
    Object.assign(live.update!, { latest: "1.1.0", stage: "ready" });
    live.scanning = true;
    assert.equal(await post("restart"), 409);
    assert.equal(restarts, 0);
  });

  test("a check that fails says so, and keeps an update found before", async () => {
    await post("check");
    latest = async () => Promise.reject(new Error("offline"));
    await post("check");
    const { latest: found, problem } = await update();
    assert.equal(found, "1.1.0");
    assert.match(problem!, /Couldn’t check/);
  });

  test("a download that fails can be tried again", async () => {
    await post("check");
    download = async () => Promise.reject(new Error("bad signature"));
    await post("download");
    await new Promise((r) => setTimeout(r, 10));
    const { stage, problem } = await update();
    assert.equal(stage, null);
    assert.match(problem!, /couldn’t be installed/);
    assert.equal(await post("download"), 200);
  });

  test("only a check made in the background notifies, once for each version", async () => {
    await checkForUpdate();
    assert.equal(news.length, 0);
    await checkForUpdate({ notify: true });
    await checkForUpdate({ notify: true });
    assert.deepEqual(news.map((n) => n.title), ["Wi-Fi Detective 1.1.0 is available"]);
  });
});
