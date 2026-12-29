import assert from "node:assert/strict";
import { test } from "node:test";
import { run } from "../server/net/command.ts";
import { deepScan } from "../server/scanner/deep.ts";
import { measureDelay } from "../server/scanner/health.ts";
import { buildCommand } from "../server/scanner/privileged.ts";
import { store } from "../server/store.ts";
import type { OnNetwork } from "../server/store/on-network.ts";
import { device } from "./helpers.ts";

/*
 * Some mistakes are prevented by types: the wrong code doesn't compile. These lines are wrong on purpose, and the type
 * check fails if one of them ever becomes allowed. Nothing in here runs.
 */
type Store = typeof store;
type Unprotected = { [K in keyof Store]: K extends `save${string}` ? (Store[K] extends (on: infer On, ...rest: never[]) => unknown ? (On extends OnNetwork ? never : K) : K) : never }[keyof Store];
/** Names any method that saves without proof of the network, including one added later */
const everySaveNeedsProof: [Unprotected] extends [never] ? true : Unprotected = true;

export async function wrong() {
  // @ts-expect-error -- a network's ID isn't proof that this Mac is on it
  store.saveSignal("home", "", -50);
  // @ts-expect-error -- a scan's result needs proof that the Mac stayed
  store.recordScan({}, {}, {});
  // @ts-expect-error -- a remembered address may belong to another device now
  await deepScan(device(), [], null, 30, () => {});
  // @ts-expect-error -- the same, for a command run with sudo
  buildCommand({ nmapPath: "", ip: "192.0.2.2", mac: "", iface: "en0" });
  // @ts-expect-error -- a command's text can't be used without checking it worked
  return (await run("true", [])).text;
}

test("every way of saving a result needs proof of the network", () => assert.equal(everySaveNeedsProof, true));

test("how a command ended is never mistaken for what it said", async () => {
  const node = (code: string, ms?: number) => run(process.execPath, ["-e", code], ms);
  assert.deepEqual(await node("process.stdout.write('hi')"), { ok: true, text: "hi" });
  const failed = await node("process.stdout.write('hi'); process.exitCode = 2");
  assert.deepEqual([failed.ok, !failed.ok && failed.finished, !failed.ok && failed.partial], [false, true, "hi"]);
  const stopped = await node("process.stdout.write('hi'); setInterval(() => {}, 1000)", 1000);
  assert.deepEqual(stopped, { ok: false, error: "It took too long", finished: false, partial: "hi" });
  const missing = await run("/none", []);
  assert.deepEqual([missing.ok, !missing.ok && missing.finished], [false, false]);
});

test("a ping that couldn't run isn't a connection losing everything", async () => {
  const { PATH } = process.env;
  process.env.PATH = "/none";
  try {
    await assert.rejects(measureDelay("192.0.2.1", 1), /Couldn’t time/);
  } finally {
    process.env.PATH = PATH;
  }
});
