import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { routerClient } from "../server/routers/client.ts";
import { within } from "../server/routers/within.ts";

test("a page that never finishes is stopped in time, even if memory is freed while waiting", async () => {
  setFlagsFromString("--expose-gc");
  const freeMemory = runInNewContext("gc") as () => void;
  const server = http.createServer((_, res) => void res.write("Half"));
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  const freeing = setInterval(freeMemory, 50);
  try {
    const started = Date.now();
    const client = routerClient("127.0.0.1", (server.address() as AddressInfo).port, AbortSignal.timeout(5000));
    assert.equal(await client.get("/", { timeoutMs: 300 }), null);
    assert.ok(Date.now() - started < 3000, "it waited for the deadline instead");
  } finally {
    clearInterval(freeing);
    server.close();
    server.closeAllConnections();
  }
});

test("the deadline stops a request that was given longer", async () => {
  const deadline = new AbortController();
  const signal = within(deadline.signal, 60_000);
  assert.ok(!signal.aborted);
  deadline.abort();
  assert.ok(signal.aborted && within(deadline.signal, 60_000).aborted);
});
