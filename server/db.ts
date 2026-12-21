import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

export const DATA_DIR = process.env.WIFI_DETECTIVE_DATA ?? path.resolve(import.meta.dirname, "../data");
export const DB_FILE = path.join(DATA_DIR, "wifi-detective.db");

/**
 * Schema migrations, applied in order. PRAGMA user_version records how many have run.
 * Never edit a released migration — append a new one.
 */
interface Migration {
  sql: string;
  /** Rebuilding a table that others reference needs foreign keys off (can't be toggled inside a transaction) */
  foreignKeysOff?: boolean;
}

const MIGRATIONS: (string | Migration)[] = [
  /* 1: initial schema */ `
  CREATE TABLE devices (
    mac         TEXT PRIMARY KEY,
    first_seen  TEXT NOT NULL,
    last_seen   TEXT NOT NULL,
    last_ip     TEXT,
    trusted     INTEGER NOT NULL DEFAULT 0,
    nickname    TEXT,
    hostname    TEXT,      -- last known name, used when a device is quiet in a later scan
    upnp_name   TEXT
  );

  CREATE TABLE scans (
    id           TEXT PRIMARY KEY,
    kind         TEXT NOT NULL CHECK (kind IN ('network', 'deep')),
    target_mac   TEXT,     -- deep scans only
    started_at   TEXT NOT NULL,
    finished_at  TEXT NOT NULL,
    duration_ms  INTEGER NOT NULL,
    score        INTEGER,
    nmap_used    INTEGER NOT NULL DEFAULT 0,
    network_json TEXT,     -- NetworkInfo snapshot (network scans)
    details_json TEXT      -- deep-scan extras, or summary for imported history
  );
  CREATE INDEX scans_kind_time ON scans (kind, finished_at);
  CREATE INDEX scans_target ON scans (target_mac, finished_at);

  -- One row per device per network scan
  CREATE TABLE observations (
    scan_id        TEXT NOT NULL REFERENCES scans (id) ON DELETE CASCADE,
    mac            TEXT NOT NULL,
    ip             TEXT NOT NULL,
    hostname       TEXT,
    vendor         TEXT,
    kind           TEXT NOT NULL,
    randomized_mac INTEGER NOT NULL,
    is_gateway     INTEGER NOT NULL,
    is_self        INTEGER NOT NULL,
    is_new         INTEGER NOT NULL,
    ttl            INTEGER,
    os_guess       TEXT,
    netbios_name   TEXT,
    snmp           TEXT,
    upnp_json      TEXT,
    mdns_json      TEXT,
    PRIMARY KEY (scan_id, mac)
  );
  CREATE INDEX observations_mac ON observations (mac);

  -- One row per open port per device per scan (network or deep)
  CREATE TABLE services (
    scan_id   TEXT NOT NULL REFERENCES scans (id) ON DELETE CASCADE,
    mac       TEXT NOT NULL,
    proto     TEXT NOT NULL DEFAULT 'tcp',
    port      INTEGER NOT NULL,
    service   TEXT NOT NULL,
    banner    TEXT,
    product   TEXT,
    version   TEXT,
    extrainfo TEXT,
    cpe       TEXT,
    source    TEXT NOT NULL CHECK (source IN ('builtin', 'nmap')),
    PRIMARY KEY (scan_id, mac, proto, port)
  );
  CREATE INDEX services_mac_port ON services (mac, port);

  CREATE TABLE script_results (
    scan_id   TEXT NOT NULL REFERENCES scans (id) ON DELETE CASCADE,
    mac       TEXT NOT NULL,
    port      INTEGER NOT NULL,
    script_id TEXT NOT NULL,
    output    TEXT NOT NULL
  );
  CREATE INDEX script_results_scan ON script_results (scan_id, mac, port);

  CREATE TABLE findings (
    scan_id        TEXT NOT NULL REFERENCES scans (id) ON DELETE CASCADE,
    finding_key    TEXT NOT NULL,   -- stable across scans, e.g. port:<mac>:23
    severity       TEXT NOT NULL,
    category       TEXT NOT NULL,
    mac            TEXT,
    title          TEXT NOT NULL,
    detail         TEXT NOT NULL,
    recommendation TEXT NOT NULL,
    first_seen_at  TEXT NOT NULL,
    PRIMARY KEY (scan_id, finding_key)
  );
  CREATE INDEX findings_key ON findings (finding_key);
  `,

  /* 2: privileged scans (user-run sudo nmap, imported from XML) */ {
    foreignKeysOff: true,
    sql: `
    CREATE TABLE scans_new (
      id           TEXT PRIMARY KEY,
      kind         TEXT NOT NULL CHECK (kind IN ('network', 'deep', 'privileged')),
      target_mac   TEXT,
      started_at   TEXT NOT NULL,
      finished_at  TEXT NOT NULL,
      duration_ms  INTEGER NOT NULL,
      score        INTEGER,
      nmap_used    INTEGER NOT NULL DEFAULT 0,
      network_json TEXT,
      details_json TEXT
    );
    INSERT INTO scans_new SELECT * FROM scans;
    DROP TABLE scans;
    ALTER TABLE scans_new RENAME TO scans;
    CREATE INDEX scans_kind_time ON scans (kind, finished_at);
    CREATE INDEX scans_target ON scans (target_mac, finished_at);

    ALTER TABLE script_results ADD COLUMN proto TEXT NOT NULL DEFAULT 'tcp';

    -- Commands handed to the user, waiting for their result file
    CREATE TABLE privileged_requests (
      mac         TEXT PRIMARY KEY,
      ip          TEXT NOT NULL,
      command     TEXT NOT NULL,
      output_path TEXT NOT NULL,
      created_at  TEXT NOT NULL
    );
    `,
  },

  /* 3: DHCP checks are network-wide, so they get their own history instead of living in one device's scan */ `
  CREATE TABLE dhcp_checks (
    id           TEXT PRIMARY KEY,
    checked_at   TEXT NOT NULL,
    source       TEXT NOT NULL CHECK (source IN ('device-scan', 'network-check')),
    source_mac   TEXT,
    gateway      TEXT,
    servers_json TEXT NOT NULL
  );
  CREATE INDEX dhcp_checks_time ON dhcp_checks (checked_at);
  `,
];

let db: DatabaseSync | null = null;

export function getDb(): DatabaseSync {
  if (db) return db;
  fs.mkdirSync(DATA_DIR, { recursive: true });
  db = new DatabaseSync(DB_FILE);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000;");
  migrate(db);
  return db;
}

function migrate(d: DatabaseSync) {
  const current = Number((d.prepare("PRAGMA user_version").get() as { user_version: number }).user_version);
  for (let i = current; i < MIGRATIONS.length; i++) {
    const m = MIGRATIONS[i]!;
    const { sql, foreignKeysOff } = typeof m === "string" ? { sql: m, foreignKeysOff: false } : m;
    if (foreignKeysOff) d.exec("PRAGMA foreign_keys = OFF");
    try {
      tx(d, () => {
        d.exec(sql);
        if (foreignKeysOff) {
          const broken = d.prepare("PRAGMA foreign_key_check").all();
          if (broken.length) throw new Error(`Migration ${i + 1} broke ${broken.length} foreign key(s)`);
        }
        d.exec(`PRAGMA user_version = ${i + 1}`);
      });
    } finally {
      if (foreignKeysOff) d.exec("PRAGMA foreign_keys = ON");
    }
  }
}

export function tx<T>(d: DatabaseSync, fn: () => T): T {
  d.exec("BEGIN");
  try {
    const out = fn();
    d.exec("COMMIT");
    return out;
  } catch (e) {
    d.exec("ROLLBACK");
    throw e;
  }
}
