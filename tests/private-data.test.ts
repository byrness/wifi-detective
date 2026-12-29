import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { savedKey } from "../server/access-key.ts";
import { startServer } from "../server/app.ts";
import { watchConnection } from "../server/current-network.ts";
import { closeDb } from "../server/db.ts";
import { store } from "../server/store.ts";
import { resetMac } from "./fake-mac.ts";
import { device, network, on, PRINTER, ROUTER, stayed, tempDir } from "./helpers.ts";

const SECRET = "secret-printer-name";
const base = tempDir();
const dir = path.join(base, "data");
after(closeDb);

const files = (folder: string): string[] =>
  fs.readdirSync(folder, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(folder, e.name)) : [path.join(folder, e.name)]));
const holding = () => files(dir).filter((f) => fs.readFileSync(f).includes(SECRET)).map((f) => path.relative(dir, f));
const write = (name: string, text = SECRET) => {
  fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
  fs.writeFileSync(path.join(dir, name), text, { mode: 0o644 });
};
const mode = (name: string) => fs.statSync(path.join(dir, name)).mode & 0o777;

test("scan data is only open to this account, and deleting a network's scans leaves no trace of them", async () => {
  // As an older version left them
  write("privileged/imported/old.xml");
  write("backups/2026-01-01T10-00-00-000Z-v14.db");
  write("state.json.migrated");
  // Not the app's own, so it isn't the app's to delete
  write("backups/mine.db", "kept");
  fs.chmodSync(path.join(dir, "privileged"), 0o755);

  resetMac();
  const server = await startServer({ port: 0, accessKey: null, dataDir: dir, distDir: `${dir}/none` });
  try {
    for (const f of ["wifi-detective.db", "wifi-detective.db-wal", "state.json.migrated"]) assert.equal(mode(f), 0o600, f);
    for (const f of ["privileged", "backups"]) assert.equal(mode(f), 0o700, f);

    const at = new Date().toISOString();
    const scan = (routerMac: string, hostname: string, mac: string) => {
      const d = device({ mac, hostname });
      store.recordScan(stayed, { id: `s-${routerMac}`, networkId: "", startedAt: at, finishedAt: at, durationMs: 1, network: network(), devices: [d], findings: [], resolvedFindings: [], nmapUsed: false, score: 100 }, { [mac]: { ...d, lastIp: d.ip } }, { routerMac, cidr: "192.0.2.0/24", wifiName: null, routerName: null });
      return store.networks.find((n) => n.routerMac === routerMac)!.id;
    };
    const other = scan("00:00:5e:00:53:99", "kept.example", "00:00:5e:00:53:03");
    const id = scan(ROUTER, SECRET, PRINTER);
    // A command still waiting on the other network keeps its file
    write("privileged/waiting.xml", "kept");
    store.savePrivilegedRequest(on(other), { mac: "00:00:5e:00:53:03", ip: "192.0.2.3", command: "", outputPath: path.join(dir, "privileged", "waiting.xml"), createdAt: at });
    await watchConnection();
    assert.ok(holding().length >= 4, "it's in several files to begin with");

    assert.equal((await fetch(`${server.url}/api/networks/${id}`, { method: "DELETE" })).status, 200);
    assert.deepEqual(holding(), []);
    assert.deepEqual(store.networks.map((n) => n.id), [other]);
    assert.ok(fs.existsSync(path.join(dir, "backups/mine.db")));
    assert.ok(fs.existsSync(path.join(dir, "privileged/waiting.xml")));
  } finally {
    server.close();
  }
});

test("browser mode's key is private and stays the same, unless the file is damaged", () => {
  const folder = path.join(base, "new");
  const key = savedKey(folder);
  assert.match(key, /^[\w-]{43}$/);
  assert.equal(fs.statSync(path.join(folder, "dashboard-key")).mode & 0o777, 0o600);
  assert.equal(savedKey(folder), key);
  fs.writeFileSync(path.join(folder, "dashboard-key"), "");
  assert.notEqual(savedKey(folder), key);
  assert.match(savedKey(folder), /^[\w-]{43}$/);
});
