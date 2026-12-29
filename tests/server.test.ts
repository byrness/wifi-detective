import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import { after, before, describe, test } from "node:test";
import { startServer, type RunningServer } from "../server/app.ts";
import { tempDir } from "./helpers.ts";

// The demo mode never scans or reads the real network, so these tests can't either
let server: RunningServer;
const dir = tempDir(); // made here because one made inside before() is deleted as soon as that finishes
before(async () => {
  const distDir = `${dir}/dist`;
  fs.mkdirSync(distDir);
  fs.writeFileSync(`${distDir}/index.html`, "<title>Dashboard</title>");
  server = await startServer({ port: 0, accessKey: null, dataDir: dir, distDir, demo: true });
});
after(() => server.close());

/** fetch won't send these headers, so ask the way a browser would */
const ask = (method: string, path: string, headers: Record<string, string> = {}) =>
  new Promise<number>((resolve, reject) => {
    const req = http.request(new URL(path, server.url), { method, headers }, (res) => {
      res.resume();
      resolve(res.statusCode!);
    });
    req.on("error", reject);
    req.end();
  });

test("the demo never signs in to a router, and the state says whether passwords can be saved", async () => {
  assert.equal(await ask("POST", "/api/networks/any/router-login"), 403);
  assert.equal(await ask("POST", "/api/networks/any/router-certificate"), 403);
  assert.equal(await ask("DELETE", "/api/networks/any/router-login"), 404);
  const state = (await (await fetch(`${server.url}/api/state`)).json()) as { canSaveLogins: boolean };
  assert.equal(state.canSaveLogins, false);
});

test("the dashboard is at the main address only", async () => {
  const page = await fetch(server.url);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Dashboard/);
  assert.equal(await ask("GET", "/devices"), 404);
});

describe("who can use the server", () => {
  const change = "/api/networks/none/accepted"; // 400 once it's let through, because it doesn't say which finding

  test("another website can't make changes", async () => {
    for (const origin of ["https://example.com", "http://example.com", "null", "http://127.0.0.1:1", `${server.url}.example.com`]) {
      assert.equal(await ask("POST", change, { origin }), 403, origin);
    }
    assert.equal(await ask("DELETE", "/api/networks/none", { origin: "https://example.com" }), 403);
  });

  test("the dashboard and local tools can", async () => {
    const { origin, port } = new URL(server.url);
    assert.equal(await ask("POST", change, { origin }), 400);
    assert.equal(await ask("POST", change, { origin: `http://localhost:${port}`, host: `localhost:${port}` }), 400);
    assert.equal(await ask("POST", change), 400);
  });

  test("another website can't put the dashboard inside its own page", async () => {
    const { headers } = await fetch(`${server.url}/api/state`);
    assert.match(headers.get("content-security-policy")!, /frame-ancestors 'none'/);
    assert.equal(headers.get("x-frame-options"), "DENY");
  });

  test("a malformed or unknown request gets a short answer", async () => {
    const bad = await fetch(`${server.url}/api/settings`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: "{bad" });
    assert.equal(bad.status, 400);
    assert.deepEqual(await bad.json(), { error: "That request couldn’t be understood" });
    const missing = await fetch(`${server.url}/api/none`);
    assert.equal(missing.status, 404);
    assert.match(((await missing.json()) as { error: string }).error, /nothing at that address/);
  });

  test("a request for another host is refused", async () => {
    assert.equal(await ask("GET", "/api/state", { host: "example.com" }), 403);
    assert.equal(await ask("GET", "/api/state"), 200);
  });
});
