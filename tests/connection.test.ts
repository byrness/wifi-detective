import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { sameConnection, watchNetworkChanges } from "../server/scanner/connection.ts";

// A stand-in for scutil: prints what it's told to, when it's told to
const fake = (script: string) => ({ command: process.execPath, args: ["-e", script], quietMs: 50, restartMs: 50 });

/** Waits for something to happen, however slow the computer is. The check after it fails if it never does. */
async function until(happened: () => boolean) {
  for (const end = Date.now() + 10_000; !happened() && Date.now() < end; ) await sleep(10);
}

test("a burst of changes is reported once, after it settles", async () => {
  let calls = 0;
  // Waits longer for quiet than the other tests, so a slow computer can't split the burst in two
  const script = `for (let i = 0; i < 3; i++) setTimeout(() => console.log("changed key [0]"), i * 10); setTimeout(() => {}, 20000)`;
  const w = watchNetworkChanges(() => calls++, { ...fake(script), quietMs: 250 });
  await until(() => calls > 0);
  await sleep(500); // long enough for a second report, if there were one
  w.stop();
  assert.equal(calls, 1);
});

test("nothing is reported while the network doesn't change", async () => {
  let calls = 0;
  const w = watchNetworkChanges(() => calls++, fake("setTimeout(() => {}, 5000)"));
  await sleep(200);
  w.stop();
  assert.equal(calls, 0);
});

test("if the watcher stops, it's started again", async () => {
  let calls = 0;
  // Each run reports one change, then exits
  const w = watchNetworkChanges(() => calls++, fake(`console.log("changed"); setTimeout(() => process.exit(0), 10)`));
  await until(() => calls >= 2);
  w.stop();
  assert.ok(calls >= 2, `reported ${calls} time(s)`);
});

test("connections are the same only with the same router and address range", () => {
  const a = { routerMac: "00:00:5e:00:53:01", cidr: "192.0.2.0/24" };
  assert.ok(sameConnection(a, { ...a }));
  assert.ok(!sameConnection(a, { ...a, cidr: "198.51.100.0/24" }));
  assert.ok(!sameConnection(a, null));
  assert.ok(sameConnection(null, null));
});
