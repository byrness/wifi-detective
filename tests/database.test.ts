import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, test } from "node:test";
import { tempDir } from "./helpers.ts";

const LATEST = 16;
const TABLES = ["devices", "scans", "observations", "services", "script_results", "findings"];

/** The module keeps one database open, so every test loads its own copy. */
let copies = 0;
const load = (): Promise<typeof import("../server/db.ts")> => import(`../server/db.ts?copy=${++copies}`);

/** A data folder holding a database made by an older version, plus any extra SQL. */
function oldData(version: number, extra = ""): string {
  const dir = tempDir();
  const d = new DatabaseSync(path.join(dir, "wifi-detective.db"));
  d.exec(fs.readFileSync(new URL(`./fixtures/v${version}.sql`, import.meta.url), "utf8"));
  d.exec("PRAGMA foreign_keys = OFF;" + extra);
  d.close();
  return dir;
}

const read = <T>(file: string, fn: (d: DatabaseSync) => T): T => {
  const d = new DatabaseSync(file, { readOnly: true });
  try {
    return fn(d);
  } finally {
    d.close();
  }
};
const version = (d: DatabaseSync) => d.prepare("PRAGMA user_version").get()!.user_version;
const rows = (d: DatabaseSync) => Object.fromEntries(TABLES.map((t) => [t, d.prepare(`SELECT * FROM ${t} ORDER BY 1, 2, 3`).all().map((r) => ({ ...r }))]));
const columns = (d: DatabaseSync) =>
  d
    .prepare("SELECT m.name AS tbl, c.name, c.type, c.\"notnull\", c.dflt_value, c.pk FROM sqlite_schema m, pragma_table_info(m.name) c WHERE m.type = 'table' ORDER BY 1, c.cid")
    .all();
const indexes = (d: DatabaseSync) => d.prepare("SELECT name, tbl_name FROM sqlite_schema WHERE type = 'index' ORDER BY 1").all();
const backups = (dir: string) => (fs.existsSync(path.join(dir, "backups")) ? fs.readdirSync(path.join(dir, "backups")).sort() : []);

async function open(dir: string) {
  const m = await load();
  m.setDataDir(dir);
  try {
    m.getDb();
  } finally {
    m.closeDb();
  }
  return path.join(dir, "wifi-detective.db");
}

describe("upgrading", () => {
  for (const from of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14]) {
    test(`version ${from} keeps every row and backs up the original`, async () => {
      const dir = oldData(from);
      const file = path.join(dir, "wifi-detective.db");
      const before = read(file, rows);
      await open(dir);

      const after = read(file, rows);
      // Version 1 had no protocol column for script results; everything it recorded was TCP. Version 4 added a
      // network to each scan, which the store fills in when it opens, and when each device's trust last changed.
      // Versions 6, 9 and 16 added columns that start empty, and
      // version 13 one that starts at 0.
      const expected = {
        ...before,
        devices: before.devices!.map((r) => ({ updated_at: null, kind: null, note: null, ...r })),
        scans: before.scans!.map((r) => ({ network_id: null, ...r })),
        observations: before.observations!.map((r) => ({ ipv6_json: null, link_json: null, quiet: 0, onvif_json: null, ...r })),
        services: before.services!.map((r) => ({ ipv6: null, ...r })),
        findings: before.findings!.map((r) => ({ basis: null, subject: null, ...r })),
        script_results: before.script_results!.map((r) => ({ proto: "tcp", ...r })),
      };
      assert.deepEqual(after, expected);
      assert.equal(read(file, version), LATEST);
      assert.deepEqual(read(file, (d) => d.prepare("PRAGMA foreign_key_check").all()), []);

      const [backup, ...others] = backups(dir);
      assert.equal(others.length, 0);
      read(path.join(dir, "backups", backup!), (d) => {
        assert.equal(version(d), from);
        assert.deepEqual(rows(d), before);
      });
    });

    test(`version ${from} ends up with the same structure as a new install`, async () => {
      const [upgraded, fresh] = [await open(oldData(from)), await open(tempDir())];
      assert.deepEqual(read(upgraded, columns), read(fresh, columns));
      assert.deepEqual(read(upgraded, indexes), read(fresh, indexes));
    });
  }

  test("version 4's Wi-Fi names become labels, and names you gave are kept as yours", async () => {
    const file = await open(oldData(4));
    read(file, (d) => {
      assert.deepEqual(
        d.prepare("SELECT id, name, name_source, router_mac, cidr FROM networks ORDER BY id").all().map((r) => ({ ...r })),
        [
          { id: "net-1", name: "Example router network", name_source: "router", router_mac: "00:00:5e:00:53:01", cidr: "192.0.2.0/24" },
          { id: "net-2", name: "Example upstairs", name_source: "user", router_mac: "00:00:5e:00:53:11", cidr: "198.51.100.0/24" },
        ],
      );
      assert.deepEqual(d.prepare("SELECT network_id, wifi_name FROM network_wifi_names").all().map((r) => ({ ...r })), [{ network_id: "net-2", wifi_name: "Example Wi-Fi" }]);
    });
  });

  test("deleting a scan still removes its details afterwards", async () => {
    const m = await load();
    m.setDataDir(oldData(1));
    const d = m.getDb();
    d.exec("DELETE FROM scans");
    for (const t of ["observations", "services", "script_results", "findings"]) assert.equal(d.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get()!.n, 0, t);
    m.closeDb();
  });

  test("a failed upgrade changes nothing and leaves no redundant backup", async () => {
    // A row pointing at a scan that doesn't exist makes migration 2 stop
    const dir = oldData(1, "INSERT INTO findings VALUES ('missing','x','low','device',NULL,'x','x','x','2026-01-01');");
    const file = path.join(dir, "wifi-detective.db");
    const before = read(file, rows);
    await assert.rejects(open(dir), /Migration 2 broke 1 foreign key/);
    assert.equal(read(file, version), 1);
    assert.deepEqual(read(file, rows), before);
    assert.deepEqual(backups(dir), []);
  });

  test("keeps the newest three backups and leaves other files alone", async () => {
    const dir = oldData(2);
    const folder = path.join(dir, "backups");
    fs.mkdirSync(folder);
    const old = ["2025-01-01T00-00-00-000Z-v1.db", "2025-02-01T00-00-00-000Z-v1.db", "2025-03-01T00-00-00-000Z-v1.db"];
    for (const f of [...old, "my-own-copy.db"]) fs.writeFileSync(path.join(folder, f), "");
    await open(dir);
    const left = backups(dir);
    assert.equal(left.length, 4);
    assert.ok(!left.includes(old[0]!) && left.includes(old[1]!) && left.includes(old[2]!) && left.includes("my-own-copy.db"));
  });
});

test("the database page describes every table, and only real columns", async () => {
  const page = fs.readFileSync(new URL("../docs/database.md", import.meta.url), "utf8");
  const diagram = new Map([...page.matchAll(/^    (\w+) \{\n([\s\S]*?)^    \}/gm)].map((m) => [m[1]!, [...m[2]!.matchAll(/^ +(text|integer|real) (\w+)/gm)].map((c) => `${c[2]} ${c[1]!.toUpperCase()}`)]));
  const real = new Map<string, string[]>();
  for (const c of read(await open(tempDir()), columns) as { tbl: string; name: string; type: string }[]) real.set(c.tbl, [...(real.get(c.tbl) ?? []), `${c.name} ${c.type}`]);
  assert.deepEqual([...diagram.keys()].sort(), [...real.keys()].sort());
  for (const [table, listed] of diagram) {
    assert.deepEqual(listed.filter((c) => !real.get(table)!.includes(c)), [], table);
    assert.match(page.split("## What each table holds")[1]!, new RegExp(`\`${table}\``), table);
  }
});

describe("opening", () => {
  test("a new install starts at the latest version without a backup", async () => {
    const dir = tempDir();
    assert.equal(read(await open(dir), version), LATEST);
    assert.deepEqual(backups(dir), []);
  });

  test("current data opens unchanged without a backup", async () => {
    const dir = oldData(5);
    const file = await open(dir);
    const [before, saved] = [read(file, rows), backups(dir)];
    await open(dir);
    assert.deepEqual(read(file, rows), before);
    assert.deepEqual(backups(dir), saved);
  });

  test("data from a newer version is refused and left alone", async () => {
    const dir = oldData(2, `PRAGMA user_version = ${LATEST + 1};`);
    const bytes = () => fs.readFileSync(path.join(dir, "wifi-detective.db"));
    const before = bytes();
    await assert.rejects(open(dir), { message: /last used by a newer version/ });
    assert.ok(bytes().equals(before));
    assert.deepEqual(backups(dir), []);
  });
});
