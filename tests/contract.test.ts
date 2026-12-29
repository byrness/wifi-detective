import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import { after, before, describe, test } from "node:test";
import { KEY_HEADER, setAccessKey } from "../server/access-key.ts";
import { app, startServer, type RunningServer } from "../server/app.ts";
import { tempDir } from "./helpers.ts";

/*
 * Rules every route has to follow. The routes come from the server itself, so a new one is covered without adding it here.
 */

interface Layer {
  route?: { path: string | RegExp; methods: Record<string, boolean> };
  handle: { stack?: Layer[] };
}
const routesIn = (stack: Layer[]): { method: string; path: string }[] =>
  stack.flatMap(({ route, handle }) =>
    route ? Object.keys(route.methods).map((m) => ({ method: m.toUpperCase(), path: String(route.path).replace(/:\w+/g, "none") })) : routesIn(handle.stack ?? []),
  );
const routes = routesIn((app.router as unknown as { stack: Layer[] }).stack);
const changes = routes.filter((r) => r.method !== "GET");

// The demo never scans or reads the real network, so these tests can't either
let server: RunningServer;
const dir = tempDir();
before(async () => {
  fs.mkdirSync(`${dir}/dist`);
  fs.writeFileSync(`${dir}/dist/index.html`, "<title>Dashboard</title>");
  server = await startServer({ port: 0, accessKey: null, dataDir: dir, distDir: `${dir}/dist`, demo: true });
});
after(() => server.close());

const ask = (method: string, path: string, headers: Record<string, string> = {}, body?: string) =>
  new Promise<{ status: number; headers: http.IncomingHttpHeaders; text: string }>((resolve, reject) => {
    const req = http.request(new URL(path, server.url), { method, headers, agent: false }, (res) => {
      let text = "";
      res.setEncoding("utf8").on("data", (chunk: string) => (text += chunk));
      res.on("end", () => resolve({ status: res.statusCode!, headers: res.headers, text }));
    });
    req.on("error", reject);
    req.end(body);
  });

/** Every route that breaks a rule, so a failure names them all */
async function breaking<T>(list: T[], name: (item: T) => string, ok: (item: T) => Promise<boolean>) {
  const bad: string[] = [];
  for (const item of list) if (!(await ok(item))) bad.push(name(item));
  return bad;
}
const named = (r: { method: string; path: string }) => `${r.method} ${r.path}`;

describe("every route", () => {
  test("is found, so the checks below mean something", () => {
    const known = routes.map(named);
    for (const r of ["GET /api/state", "POST /api/scan", "PATCH /api/settings", "DELETE /api/networks/none"]) assert.ok(known.includes(r), r);
  });

  test("refuses a change another website asks for", async () => {
    assert.deepEqual(await breaking(changes, named, async (r) => (await ask(r.method, r.path, { origin: "https://example.com" })).status === 403), []);
  });

  test("refuses a request sent to another name", async () => {
    assert.deepEqual(await breaking(routes, named, async (r) => (await ask(r.method, r.path, { host: "example.com" })).status === 403), []);
  });

  test("gives a malformed request a short answer", async () => {
    const short = async (r: { method: string; path: string }) => {
      const { status, text } = await ask(r.method, r.path, { "content-type": "application/json" }, "{bad");
      return (status === 400 || status === 403) && text.length < 200 && typeof (JSON.parse(text) as { error?: unknown }).error === "string";
    };
    assert.deepEqual(await breaking(changes.filter((r) => r.method !== "DELETE"), named, short), []);
  });

  test("can't scan or test anything in the demo", async () => {
    // Everything else is refused by default here, so a new action has to be blocked in the demo or listed on purpose
    const HARMLESS = ["POST /api/tools/refresh", "POST /api/networks/none/accepted", "POST /api/update/check", "POST /api/update/download", "POST /api/update/restart"];
    const actions = changes.filter((r) => r.method === "POST" && !HARMLESS.includes(named(r)));
    assert.deepEqual(await breaking(actions, named, async (r) => (await ask(r.method, r.path)).status === 403), []);
  });
});

test("no page can be put inside another website", async () => {
  const pages = ["/", "/api/state", "/none"];
  const blocked = async (p: string) => {
    const { headers } = await ask("GET", p);
    // Express has a policy of its own for an address that doesn't exist, so only the older header is there
    const policy = p === "/none" || /frame-ancestors 'none'/.test(String(headers["content-security-policy"]));
    return policy && headers["x-frame-options"] === "DENY";
  };
  assert.deepEqual(await breaking(pages, String, blocked), []);
});

test("an unknown address is an error, never the dashboard", async () => {
  assert.deepEqual(await breaking(["/devices", "/a/b", "/api/none"], String, async (p) => (await ask("GET", p)).status === 404), []);
});

describe("with an access key", () => {
  const key = "made-up-key";
  before(() => setAccessKey(key));
  after(() => setAccessKey(null));
  const OPEN = "GET /api/open"; // the link that hands out the cookie, which checks the key itself
  const open = (k: string) => ask("GET", `/api/open?key=${k}`);

  test("every route refuses a request without it, or with the wrong one", async () => {
    const closed = routes.filter((r) => named(r) !== OPEN);
    const refused = async (r: { method: string; path: string }) => {
      const wrong: Record<string, string>[] = [{}, { [KEY_HEADER]: "wrong" }, { cookie: `other=${key}` }];
      for (const headers of wrong) if ((await ask(r.method, r.path, headers)).status !== 401) return false;
      return true;
    };
    assert.deepEqual(await breaking(closed, named, refused), []);
    assert.equal((await ask("GET", "/api/none")).status, 401);
    assert.equal((await ask("GET", "/")).status, 200, "the page itself has nothing private in it");
  });

  test("the Mac app's header lets it in", async () => {
    assert.equal((await ask("GET", "/api/state", { [KEY_HEADER]: key })).status, 200);
  });

  test("the link gives a browser a cookie that pages can't read and other sites can't use", async () => {
    assert.equal((await open("wrong")).status, 403);
    assert.equal((await ask("GET", "/api/open")).status, 403);
    const { status, headers } = await open(key);
    assert.deepEqual([status, headers.location], [302, "/"]);
    const [cookie] = headers["set-cookie"]!;
    assert.match(cookie!, /HttpOnly/);
    assert.match(cookie!, /SameSite=Strict/);
    const mine = cookie!.split(";")[0]!;
    assert.equal((await ask("GET", "/api/state", { cookie: `a=b; ${mine}` })).status, 200);
    assert.equal((await ask("POST", "/api/tools/refresh", { cookie: mine, origin: "https://example.com" })).status, 403);
  });
});
