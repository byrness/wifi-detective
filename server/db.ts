import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

let dir: string | null = null;
let closed = false;

/** Must be called before the database is first used. */
export function setDataDir(d: string) {
  dir = d;
}

/** Folder holding the database and privileged scan files. */
export function dataDir(): string {
  if (!dir) throw new Error("The data folder hasn't been set");
  return dir;
}

/** Makes a folder only this account can open. Scan data is a map of someone's home */
export function privateFolder(folder: string) {
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  fs.chmodSync(folder, 0o700); // one made by an older version was open to other accounts
}

/** The same for the database, and the copies older versions left beside it. SQLite gives its other files the same access. */
function privateFiles() {
  for (const name of fs.readdirSync(dataDir())) if (/^(wifi-detective|state)\..*(db|db-wal|db-shm|json|migrated)$/.test(name)) fs.chmodSync(path.join(dataDir(), name), 0o600);
  for (const name of ["backups", "privileged"]) if (fs.existsSync(path.join(dataDir(), name))) privateFolder(path.join(dataDir(), name));
}

const backupFolder = () => path.join(dataDir(), "backups");
const backupsIn = (folder: string) => (fs.existsSync(folder) ? fs.readdirSync(folder).filter((f) => /^\d{4}-.*-v\d+\.db$/.test(f)).sort() : []); // names start with the date

/**
 * Makes sure what was deleted can't be read from the files any more. SQLite only marks the space as free, and the copies
 * made before upgrades, and of the store used before SQLite, still hold everything.
 */
export function eraseDeleted() {
  for (const name of backupsIn(backupFolder())) fs.rmSync(path.join(backupFolder(), name), { force: true });
  fs.rmSync(path.join(dataDir(), "state.json.migrated"), { force: true });
  getDb().exec("VACUUM; PRAGMA wal_checkpoint(TRUNCATE)");
}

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

  /* 4: separate history for each network. Existing scans are given a network when the store opens. */ `
  CREATE TABLE networks (
    id          TEXT PRIMARY KEY,
    name        TEXT NOT NULL,   -- starts as the router's name or the Wi-Fi name; the user can change it
    wifi_name   TEXT,            -- only read when the user turns on Wi-Fi names and allows Location access
    router_mac  TEXT,
    cidr        TEXT NOT NULL,
    first_seen  TEXT NOT NULL,
    last_seen   TEXT NOT NULL
  );
  CREATE INDEX networks_router ON networks (router_mac, cidr);

  ALTER TABLE scans ADD COLUMN network_id TEXT REFERENCES networks (id);
  CREATE INDEX scans_network ON scans (network_id, kind, finished_at);
  ALTER TABLE dhcp_checks ADD COLUMN network_id TEXT REFERENCES networks (id);

  -- When each device was first seen on each network, and its trust and nickname there if those are kept separately
  CREATE TABLE network_devices (
    network_id  TEXT NOT NULL REFERENCES networks (id) ON DELETE CASCADE,
    mac         TEXT NOT NULL,
    first_seen  TEXT NOT NULL,
    last_seen   TEXT NOT NULL,
    trusted     INTEGER NOT NULL DEFAULT 0,
    nickname    TEXT,
    updated_at  TEXT,            -- when trust or nickname last changed, to merge them if the setting changes back
    PRIMARY KEY (network_id, mac)
  );
  ALTER TABLE devices ADD COLUMN updated_at TEXT;

  CREATE TABLE settings (
    key    TEXT PRIMARY KEY,
    value  TEXT NOT NULL
  );
  `,

  /* 5: Wi-Fi names only label a network; its router and address range decide which network a scan belongs to */ `
  CREATE TABLE network_wifi_names (
    network_id  TEXT NOT NULL REFERENCES networks (id) ON DELETE CASCADE,
    wifi_name   TEXT NOT NULL,
    first_seen  TEXT NOT NULL,
    last_seen   TEXT NOT NULL,
    PRIMARY KEY (network_id, wifi_name)
  );
  INSERT INTO network_wifi_names SELECT id, wifi_name, first_seen, last_seen FROM networks WHERE wifi_name IS NOT NULL;

  -- Where the name came from: 'router' and 'wifi' names are automatic and can change; a 'user' name never does
  ALTER TABLE networks ADD COLUMN name_source TEXT NOT NULL DEFAULT 'router';
  UPDATE networks SET name_source = CASE
    WHEN name = wifi_name THEN 'wifi'
    WHEN name LIKE '% network' OR name LIKE 'Network %' THEN 'router'
    ELSE 'user' END;
  ALTER TABLE networks ADD COLUMN router_name TEXT;   -- what the router calls itself, to show beside the name
  ALTER TABLE networks DROP COLUMN wifi_name;
  `,

  /* 6: devices to review, accepted findings, your own device types and notes, IPv6, and automatic scans */ `
  -- 'needed': joined after the network's first scan and nobody has looked yet. 'done': looked at. NULL: was there from the start
  ALTER TABLE network_devices ADD COLUMN review TEXT;
  -- Facts about the device itself, so they're the same on every network
  ALTER TABLE devices ADD COLUMN kind TEXT;
  ALTER TABLE devices ADD COLUMN note TEXT;

  ALTER TABLE networks ADD COLUMN auto_scan_hours INTEGER NOT NULL DEFAULT 0;

  ALTER TABLE observations ADD COLUMN ipv6_json TEXT;
  ALTER TABLE services ADD COLUMN ipv6 TEXT;      -- 'also' or 'only' when it answered over IPv6

  ALTER TABLE findings ADD COLUMN basis TEXT;     -- the facts it rests on. If they change, accepting it no longer applies
  ALTER TABLE findings ADD COLUMN subject TEXT;   -- the device name used in its text, so reports can leave it out

  CREATE TABLE accepted_findings (
    network_id   TEXT NOT NULL REFERENCES networks (id) ON DELETE CASCADE,
    finding_key  TEXT NOT NULL,
    severity     TEXT NOT NULL,
    basis        TEXT,
    note         TEXT,
    accepted_at  TEXT NOT NULL,
    PRIMARY KEY (network_id, finding_key)
  );
  `,

  /* 7: the Health page: Wi-Fi signal between scans, and speed tests */ `
  CREATE TABLE signal_readings (
    network_id  TEXT NOT NULL REFERENCES networks (id) ON DELETE CASCADE,
    at          TEXT NOT NULL,
    signal_dbm  INTEGER NOT NULL,
    PRIMARY KEY (network_id, at)
  );
  CREATE TABLE speed_tests (
    network_id  TEXT NOT NULL REFERENCES networks (id) ON DELETE CASCADE,
    at          TEXT NOT NULL,
    down_mbps   REAL NOT NULL,
    up_mbps     REAL NOT NULL,
    idle_ms     REAL,
    busy_ms     REAL,
    bytes_used  INTEGER,
    signal_dbm  INTEGER,         -- the Wi-Fi signal when it started, if on Wi-Fi
    PRIMARY KEY (network_id, at)
  );
  `,

  /* 8: how quickly the router and the internet reply, to tell where a slowdown is */ `
  CREATE TABLE connection_checks (
    network_id  TEXT NOT NULL REFERENCES networks (id) ON DELETE CASCADE,
    at          TEXT NOT NULL,
    quiet_json  TEXT NOT NULL,
    busy_json   TEXT,            -- during a speed test, if it ran with one
    signal_dbm  INTEGER,         -- NULL when not on Wi-Fi
    PRIMARY KEY (network_id, at)
  );
  `,

  /* 9: how each device is connected, from routers that say */ `
  ALTER TABLE observations ADD COLUMN link_json TEXT;
  ALTER TABLE networks ADD COLUMN router_model TEXT;  -- set when it's a router whose details can be read
  `,

  /* 10: how the line to the internet provider was doing */ `
  ALTER TABLE connection_checks ADD COLUMN line_json TEXT;  -- NULL when no router could say
  `,

  /* 11: how much data the home uses. The router's running totals, so what was used is the rise between two */ `
  CREATE TABLE usage_readings (
    network_id  TEXT NOT NULL REFERENCES networks(id) ON DELETE CASCADE,
    at          TEXT NOT NULL,
    router      TEXT NOT NULL,
    started_at  TEXT,               -- when the router last started; NULL if it doesn't say
    received    INTEGER NOT NULL,   -- bytes since then
    sent        INTEGER NOT NULL,
    PRIMARY KEY (network_id, at)
  ) WITHOUT ROWID;
  `,

  /* 12: which network a pending command was made for. Nothing says where the ones waiting now were, so they're dropped */ `
  DELETE FROM privileged_requests;
  ALTER TABLE privileged_requests ADD COLUMN network_id TEXT REFERENCES networks(id) ON DELETE CASCADE;
  `,

  /* 13: devices a scan listed that gave no sign of being there */ `
  ALTER TABLE observations ADD COLUMN quiet INTEGER NOT NULL DEFAULT 0;
  `,

  /* 14: the Wi-Fi in each room, measured by carrying the Mac there */ `
  CREATE TABLE room_checks (
    network_id  TEXT NOT NULL REFERENCES networks (id) ON DELETE CASCADE,
    at          TEXT NOT NULL,
    room        TEXT NOT NULL COLLATE NOCASE,
    signal_dbm  INTEGER NOT NULL,   -- the average during the check
    lowest_dbm  INTEGER NOT NULL,
    noise_dbm   INTEGER,
    band        TEXT,
    quiet_json  TEXT NOT NULL,
    down_mbps   REAL,               -- NULL when speed wasn't tested
    up_mbps     REAL,
    PRIMARY KEY (network_id, at)
  );
  `,

  /* 15: who's here: quick checks between scans, and when each device came and went */ `
  ALTER TABLE networks ADD COLUMN presence_minutes INTEGER NOT NULL DEFAULT 0;      -- between checks, or 0 for none
  ALTER TABLE networks ADD COLUMN presence_notify TEXT NOT NULL DEFAULT 'off';      -- for devices that aren't trusted
  ALTER TABLE networks ADD COLUMN presence_gone_minutes INTEGER NOT NULL DEFAULT 15;
  ALTER TABLE networks ADD COLUMN presence_started_at TEXT;   -- the first check since it was turned on
  ALTER TABLE networks ADD COLUMN presence_since TEXT;        -- the first check since the last long gap, such as the Mac sleeping
  ALTER TABLE networks ADD COLUMN presence_checked_at TEXT;   -- the latest check
  ALTER TABLE network_devices ADD COLUMN notify TEXT;         -- NULL follows the network's setting

  CREATE TABLE visits (
    network_id   TEXT NOT NULL REFERENCES networks (id) ON DELETE CASCADE,
    mac          TEXT NOT NULL,
    started_at   TEXT NOT NULL,                -- when it first answered
    saw_arrival  INTEGER NOT NULL,             -- 0 when it was already there as checking began
    last_at      TEXT NOT NULL,                -- when it last answered
    ended        TEXT CHECK (ended IN ('left', 'unknown')),  -- NULL while it's here. 'unknown': it went while nothing was checking
    misses       INTEGER NOT NULL DEFAULT 0,   -- checks in a row it hasn't answered
    announced    INTEGER NOT NULL DEFAULT 0,   -- a notification said it joined
    PRIMARY KEY (network_id, mac, started_at)
  );
  `,

  /* 16: what cameras say about themselves over ONVIF */ `
  ALTER TABLE observations ADD COLUMN onvif_json TEXT;
  `,
];

const KEEP_BACKUPS = 3;

/** The database was last used by a newer version, whose structure this one doesn't know. */
export class DatabaseTooNewError extends Error {
  constructor() {
    super("Your scan data was last used by a newer version of Wi-Fi Detective. Install the latest version to open it. Your data hasn't been changed.");
  }
}

let db: DatabaseSync | null = null;

export function getDb(): DatabaseSync {
  if (db) return db;
  if (closed) throw new Error("The database is closed"); // e.g. a scan finishing while the app quits
  fs.mkdirSync(dataDir(), { recursive: true, mode: 0o700 });
  const opened = new DatabaseSync(path.join(dataDir(), "wifi-detective.db"));
  try {
    const version = schemaVersion(opened);
    if (version > MIGRATIONS.length) throw new DatabaseTooNewError();
    opened.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA secure_delete = ON; PRAGMA busy_timeout = 3000;");
    privateFiles();
    if (version > 0 && version < MIGRATIONS.length) upgradeWithBackup(opened, version);
    else migrate(opened);
  } catch (e) {
    opened.close();
    throw e;
  }
  db = opened;
  return db;
}

const schemaVersion = (d: DatabaseSync) => Number((d.prepare("PRAGMA user_version").get() as { user_version: number }).user_version);

/** Saves a complete copy before the structure changes, and keeps the newest few. If the copy fails, nothing is upgraded. */
function upgradeWithBackup(d: DatabaseSync, version: number) {
  const folder = backupFolder();
  privateFolder(folder);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backup = path.join(folder, `${stamp}-v${version}.db`);
  d.prepare("VACUUM INTO ?").run(backup);
  try {
    migrate(d);
  } catch (e) {
    // Nothing changed, so this copy is redundant. Without this, retrying would push out older backups.
    if (schemaVersion(d) === version) fs.rmSync(backup);
    throw e;
  }
  for (const old of backupsIn(folder).slice(0, -KEEP_BACKUPS)) fs.rmSync(path.join(folder, old));
}

export function closeDb() {
  closed = true;
  db?.close();
  db = null;
}

function migrate(d: DatabaseSync) {
  const current = schemaVersion(d);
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
