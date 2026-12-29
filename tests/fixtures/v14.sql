-- A made-up database exactly as version 11 of its structure created it. Don't change it: it stands in for real old data.
PRAGMA foreign_keys=OFF;
BEGIN TRANSACTION;
CREATE TABLE accepted_findings (
    network_id   TEXT NOT NULL REFERENCES networks (id) ON DELETE CASCADE,
    finding_key  TEXT NOT NULL,
    severity     TEXT NOT NULL,
    basis        TEXT,
    note         TEXT,
    accepted_at  TEXT NOT NULL,
    PRIMARY KEY (network_id, finding_key)
  );
INSERT INTO accepted_findings VALUES('net-1','port:00:00:5e:00:53:02:23','high',NULL,'Example note','2026-01-02T11:00:00.000Z');
CREATE TABLE connection_checks (
    network_id  TEXT NOT NULL REFERENCES networks (id) ON DELETE CASCADE,
    at          TEXT NOT NULL,
    quiet_json  TEXT NOT NULL,
    busy_json   TEXT,            -- during a speed test, if it ran with one
    signal_dbm  INTEGER, line_json TEXT,         -- NULL when not on Wi-Fi
    PRIMARY KEY (network_id, at)
  );
INSERT INTO connection_checks VALUES('net-1','2026-01-02T12:20:00.000Z','{"router":{"ms":4,"lostPct":0},"internet":{"ms":16,"lostPct":0}}','{"router":{"ms":11,"lostPct":0},"internet":{"ms":90,"lostPct":0}}',-55,'{"provider":"Example Fiber","router":"EX-3000","up":true,"newErrors":0}');
CREATE TABLE devices (
    mac         TEXT PRIMARY KEY,
    first_seen  TEXT NOT NULL,
    last_seen   TEXT NOT NULL,
    last_ip     TEXT,
    trusted     INTEGER NOT NULL DEFAULT 0,
    nickname    TEXT,
    hostname    TEXT,      -- last known name, used when a device is quiet in a later scan
    upnp_name   TEXT
  , updated_at TEXT, kind TEXT, note TEXT);
INSERT INTO devices VALUES('00:00:5e:00:53:01','2026-01-01T10:00:00.000Z','2026-01-02T10:00:00.000Z','192.0.2.1',1,'Example router','router.example',NULL,NULL,NULL,NULL);
INSERT INTO devices VALUES('00:00:5e:00:53:02','2026-01-01T10:00:00.000Z','2026-01-02T10:00:00.000Z','192.0.2.2',0,NULL,'printer.example',NULL,NULL,NULL,NULL);
CREATE TABLE dhcp_checks (
    id           TEXT PRIMARY KEY,
    checked_at   TEXT NOT NULL,
    source       TEXT NOT NULL CHECK (source IN ('device-scan', 'network-check')),
    source_mac   TEXT,
    gateway      TEXT,
    servers_json TEXT NOT NULL
  , network_id TEXT REFERENCES networks (id));
INSERT INTO dhcp_checks VALUES('dhcp-1','2026-01-02T12:20:00.000Z','network-check',NULL,'192.0.2.1','[{"server":"192.0.2.1","dns":"192.0.2.1"}]','net-1');
CREATE TABLE findings (
    scan_id        TEXT NOT NULL REFERENCES scans (id) ON DELETE CASCADE,
    finding_key    TEXT NOT NULL,   -- stable across scans, e.g. port:<mac>:23
    severity       TEXT NOT NULL,
    category       TEXT NOT NULL,
    mac            TEXT,
    title          TEXT NOT NULL,
    detail         TEXT NOT NULL,
    recommendation TEXT NOT NULL,
    first_seen_at  TEXT NOT NULL, basis TEXT, subject TEXT,
    PRIMARY KEY (scan_id, finding_key)
  );
INSERT INTO findings VALUES('scan-1','port:00:00:5e:00:53:02:23','high','service','00:00:5e:00:53:02','Telnet is open on printer.example','192.0.2.2:23','Disable Telnet','2026-01-01T10:00:00.000Z',NULL,NULL);
INSERT INTO findings VALUES('scan-2','port:00:00:5e:00:53:02:23','high','service','00:00:5e:00:53:02','Telnet is open on printer.example','192.0.2.2:23','Disable Telnet','2026-01-01T10:00:00.000Z',NULL,NULL);
CREATE TABLE network_devices (
    network_id  TEXT NOT NULL REFERENCES networks (id) ON DELETE CASCADE,
    mac         TEXT NOT NULL,
    first_seen  TEXT NOT NULL,
    last_seen   TEXT NOT NULL,
    trusted     INTEGER NOT NULL DEFAULT 0,
    nickname    TEXT,
    updated_at  TEXT, review TEXT,            -- when trust or nickname last changed, to merge them if the setting changes back
    PRIMARY KEY (network_id, mac)
  );
INSERT INTO network_devices VALUES('net-1','00:00:5e:00:53:01','2026-01-01T10:00:00.000Z','2026-01-02T10:00:00.000Z',1,'Example router',NULL,NULL);
INSERT INTO network_devices VALUES('net-1','00:00:5e:00:53:02','2026-01-01T10:00:00.000Z','2026-01-02T10:00:00.000Z',0,NULL,NULL,NULL);
CREATE TABLE network_wifi_names (
    network_id  TEXT NOT NULL REFERENCES networks (id) ON DELETE CASCADE,
    wifi_name   TEXT NOT NULL,
    first_seen  TEXT NOT NULL,
    last_seen   TEXT NOT NULL,
    PRIMARY KEY (network_id, wifi_name)
  );
INSERT INTO network_wifi_names VALUES('net-2','Example Wi-Fi','2026-01-03T10:00:00.000Z','2026-01-03T10:00:00.000Z');
CREATE TABLE networks (
    id          TEXT PRIMARY KEY,
    name        TEXT NOT NULL,   -- starts as the router's name or the Wi-Fi name; the user can change it
    router_mac  TEXT,
    cidr        TEXT NOT NULL,
    first_seen  TEXT NOT NULL,
    last_seen   TEXT NOT NULL
  , name_source TEXT NOT NULL DEFAULT 'router', router_name TEXT, auto_scan_hours INTEGER NOT NULL DEFAULT 0, router_model TEXT);
INSERT INTO networks VALUES('net-1','Example router network','00:00:5e:00:53:01','192.0.2.0/24','2026-01-01T09:59:00.000Z','2026-01-02T12:20:00.000Z','router',NULL,0,'EX-3000');
INSERT INTO networks VALUES('net-2','Example upstairs','00:00:5e:00:53:11','198.51.100.0/24','2026-01-03T10:00:00.000Z','2026-01-03T10:00:00.000Z','user',NULL,0,NULL);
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
    mdns_json      TEXT, ipv6_json TEXT, link_json TEXT, quiet INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (scan_id, mac)
  );
INSERT INTO observations VALUES('scan-1','00:00:5e:00:53:01','192.0.2.1','router.example','Example Corp','router',0,1,0,0,64,NULL,NULL,NULL,NULL,'[]',NULL,'{"type":"wifi","band":"5 GHz","strength":"weak","reading":"2 of 5 bars"}',0);
INSERT INTO observations VALUES('scan-1','00:00:5e:00:53:02','192.0.2.2','printer.example','Example Corp','printer',0,0,0,0,64,NULL,NULL,NULL,NULL,'[]',NULL,NULL,0);
INSERT INTO observations VALUES('scan-2','00:00:5e:00:53:01','192.0.2.1','router.example','Example Corp','router',0,1,0,0,64,NULL,NULL,NULL,NULL,'[]',NULL,NULL,0);
INSERT INTO observations VALUES('scan-2','00:00:5e:00:53:02','192.0.2.2','printer.example','Example Corp','printer',0,0,0,0,64,NULL,NULL,NULL,NULL,'[]',NULL,NULL,1);
CREATE TABLE privileged_requests (
      mac         TEXT PRIMARY KEY,
      ip          TEXT NOT NULL,
      command     TEXT NOT NULL,
      output_path TEXT NOT NULL,
      created_at  TEXT NOT NULL,
      network_id  TEXT REFERENCES networks(id) ON DELETE CASCADE
    );
INSERT INTO privileged_requests VALUES('00:00:5e:00:53:01','192.0.2.1','sudo nmap example','/example/result.xml','2026-01-02T12:10:00.000Z','net-1');
CREATE TABLE IF NOT EXISTS "scans" (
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
    , network_id TEXT REFERENCES networks (id));
INSERT INTO scans VALUES('scan-1','network',NULL,'2026-01-01T09:59:00.000Z','2026-01-01T10:00:00.000Z',60000,85,1,'{"gateway":"192.0.2.1","dnsServers":[],"wifi":null}',NULL,'net-1');
INSERT INTO scans VALUES('scan-2','network',NULL,'2026-01-02T09:59:00.000Z','2026-01-02T10:00:00.000Z',60000,85,1,'{"gateway":"192.0.2.1","dnsServers":[],"wifi":null}',NULL,'net-1');
INSERT INTO scans VALUES('deep-1','deep','00:00:5e:00:53:02','2026-01-02T11:00:00.000Z','2026-01-02T11:01:30.000Z',90000,NULL,1,NULL,'{"ip":"192.0.2.2","ping":{"received":20},"osGuess":"Linux"}','net-1');
INSERT INTO scans VALUES('priv-1','privileged','00:00:5e:00:53:02','2026-01-02T12:00:00.000Z','2026-01-02T12:05:00.000Z',300000,NULL,1,NULL,'{"ip":"192.0.2.2"}','net-1');
CREATE TABLE script_results (
    scan_id   TEXT NOT NULL REFERENCES scans (id) ON DELETE CASCADE,
    mac       TEXT NOT NULL,
    port      INTEGER NOT NULL,
    script_id TEXT NOT NULL,
    output    TEXT NOT NULL
  , proto TEXT NOT NULL DEFAULT 'tcp');
INSERT INTO script_results VALUES('deep-1','00:00:5e:00:53:02',23,'banner','login:','tcp');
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
    source    TEXT NOT NULL CHECK (source IN ('builtin', 'nmap')), ipv6 TEXT,
    PRIMARY KEY (scan_id, mac, proto, port)
  );
INSERT INTO services VALUES('deep-1','00:00:5e:00:53:02','tcp',23,'Telnet','login:',NULL,NULL,NULL,NULL,'builtin',NULL);
INSERT INTO services VALUES('scan-1','00:00:5e:00:53:02','tcp',23,'Telnet','login:',NULL,NULL,NULL,NULL,'builtin',NULL);
INSERT INTO services VALUES('scan-2','00:00:5e:00:53:02','tcp',23,'Telnet','login:',NULL,NULL,NULL,NULL,'builtin',NULL);
CREATE TABLE settings (
    key    TEXT PRIMARY KEY,
    value  TEXT NOT NULL
  );
INSERT INTO settings VALUES('trustScope','"shared"');
CREATE TABLE signal_readings (
    network_id  TEXT NOT NULL REFERENCES networks (id) ON DELETE CASCADE,
    at          TEXT NOT NULL,
    signal_dbm  INTEGER NOT NULL,
    PRIMARY KEY (network_id, at)
  );
INSERT INTO signal_readings VALUES('net-1','2026-01-02T12:00:00.000Z',-55);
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
INSERT INTO speed_tests VALUES('net-1','2026-01-02T12:10:00.000Z',100.5,20.25,18.0,90.0,250000000,-55);
CREATE TABLE usage_readings (
    network_id  TEXT NOT NULL REFERENCES networks(id) ON DELETE CASCADE,
    at          TEXT NOT NULL,
    router      TEXT NOT NULL,
    started_at  TEXT,               -- when the router last started; NULL if it doesn't say
    received    INTEGER NOT NULL,   -- bytes since then
    sent        INTEGER NOT NULL,
    PRIMARY KEY (network_id, at)
  ) WITHOUT ROWID;
INSERT INTO usage_readings VALUES('net-1','2026-01-02T11:00:00.000Z','Example router','2026-01-01T00:00:00.000Z',1000,200);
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
INSERT INTO room_checks VALUES('net-1','2026-01-02T12:20:00.000Z','Example room',-60,-63,-92,'5 GHz','{"router":{"ms":4,"lostPct":0},"internet":{"ms":16,"lostPct":0}}',NULL,NULL);
CREATE INDEX observations_mac ON observations (mac);
CREATE INDEX services_mac_port ON services (mac, port);
CREATE INDEX script_results_scan ON script_results (scan_id, mac, port);
CREATE INDEX findings_key ON findings (finding_key);
CREATE INDEX scans_kind_time ON scans (kind, finished_at);
CREATE INDEX scans_target ON scans (target_mac, finished_at);
CREATE INDEX dhcp_checks_time ON dhcp_checks (checked_at);
CREATE INDEX networks_router ON networks (router_mac, cidr);
CREATE INDEX scans_network ON scans (network_id, kind, finished_at);
PRAGMA user_version = 14;
COMMIT;
