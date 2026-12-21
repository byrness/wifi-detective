import fs from "node:fs";
import path from "node:path";
import { dataDir, getDb, tx } from "./db.ts";
import { scoreFindings, deviceRiskScore } from "./scanner/analyze.ts";
import { dhcpFindings, NETWORK_CHECK_KEY } from "./scanner/privileged.ts";
import type {
  DeepScanResult,
  DhcpCheck,
  DhcpStatus,
  Device,
  DeviceKind,
  Finding,
  NetworkInfo,
  NmapService,
  OpenPort,
  PrivilegedRequest,
  PrivilegedScanResult,
  ScanHistoryEntry,
  ScanResult,
  Severity,
} from "../shared/types.ts";

export interface KnownDevice {
  mac: string;
  firstSeen: string;
  lastSeen: string;
  lastIp: string;
  trusted: boolean;
  nickname: string | null;
  hostname?: string | null;
  upnpName?: string | null;
}

const KEEP_SCANS = 100; // always keep at least this many network scans…
const KEEP_DAYS = 90; // …and everything newer than this
const DHCP_STALE_DAYS = 7; // older DHCP checks no longer count toward findings or the score

type Row = Record<string, string | number | null>;
const db = () => getDb();
const str = (v: unknown) => (v === null || v === undefined ? null : String(v));
const json = <T>(v: unknown): T | undefined => (typeof v === "string" ? (JSON.parse(v) as T) : undefined);

// ------------------------------------------------------------------ devices

function knownDevices(): Record<string, KnownDevice> {
  const out: Record<string, KnownDevice> = {};
  for (const r of db().prepare("SELECT * FROM devices").all() as Row[]) {
    out[r.mac as string] = {
      mac: r.mac as string,
      firstSeen: r.first_seen as string,
      lastSeen: r.last_seen as string,
      lastIp: (r.last_ip as string) ?? "",
      trusted: !!r.trusted,
      nickname: str(r.nickname),
      hostname: str(r.hostname),
      upnpName: str(r.upnp_name),
    };
  }
  return out;
}

function upsertDevice(k: KnownDevice) {
  db()
    .prepare(
      `INSERT INTO devices (mac, first_seen, last_seen, last_ip, trusted, nickname, hostname, upnp_name)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (mac) DO UPDATE SET
         last_seen = excluded.last_seen, last_ip = excluded.last_ip,
         hostname = COALESCE(excluded.hostname, devices.hostname),
         upnp_name = COALESCE(excluded.upnp_name, devices.upnp_name)`,
    )
    .run(k.mac, k.firstSeen, k.lastSeen, k.lastIp, k.trusted ? 1 : 0, k.nickname, k.hostname ?? null, k.upnpName ?? null);
}

// ------------------------------------------------------------------ writing scans

function insertServices(scanId: string, mac: string, ports: OpenPort[]) {
  const stmt = db().prepare(
    `INSERT OR REPLACE INTO services (scan_id, mac, proto, port, service, banner, product, version, extrainfo, cpe, source)
     VALUES (?, ?, 'tcp', ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const p of ports) {
    stmt.run(scanId, mac, p.port, p.service, p.banner ?? null, p.product ?? null, p.version ?? null, p.extrainfo ?? null, p.cpe ?? null, p.source ?? "builtin");
  }
}

function insertFindings(scanId: string, findings: Finding[], now: string) {
  const stmt = db().prepare(
    `INSERT OR REPLACE INTO findings (scan_id, finding_key, severity, category, mac, title, detail, recommendation, first_seen_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const f of findings) {
    stmt.run(scanId, f.id, f.severity, f.category, f.deviceMac ?? null, f.title, f.detail, f.recommendation, f.firstSeenAt ?? now);
  }
}

function latestNetworkScanId(): string | null {
  const r = db().prepare("SELECT id FROM scans WHERE kind = 'network' ORDER BY finished_at DESC LIMIT 1").get() as Row | undefined;
  return r ? (r.id as string) : null;
}

/** Mark each finding new or carry forward when it was first seen (only across consecutive scans). */
function annotateFindings(findings: Finding[], now: string) {
  const prevId = latestNetworkScanId();
  const prev = new Map<string, string>();
  if (prevId) {
    for (const r of db().prepare("SELECT finding_key, first_seen_at FROM findings WHERE scan_id = ?").all(prevId) as Row[]) {
      prev.set(r.finding_key as string, r.first_seen_at as string);
    }
  }
  for (const f of findings) {
    f.firstSeenAt = prev.get(f.id) ?? now;
    f.isNew = !!prevId && !prev.has(f.id);
  }
}

function prune() {
  const cutoff = new Date(Date.now() - KEEP_DAYS * 86_400_000).toISOString();
  db()
    .prepare(
      `DELETE FROM scans WHERE kind = 'network' AND finished_at < ?
         AND id NOT IN (SELECT id FROM scans WHERE kind = 'network' ORDER BY finished_at DESC LIMIT ?)`,
    )
    .run(cutoff, KEEP_SCANS);
  // Old deep scans go too, but always keep the latest one per device
  db()
    .prepare(
      `DELETE FROM scans WHERE kind IN ('deep', 'privileged') AND finished_at < ?
         AND id NOT IN (SELECT id FROM scans s WHERE kind IN ('deep', 'privileged')
                        AND finished_at = (SELECT MAX(finished_at) FROM scans WHERE kind = s.kind AND target_mac = s.target_mac))`,
    )
    .run(cutoff);
  db()
    .prepare("DELETE FROM dhcp_checks WHERE checked_at < ? AND id != (SELECT id FROM dhcp_checks ORDER BY checked_at DESC LIMIT 1)")
    .run(cutoff);
}

function writeNetworkScan(result: ScanResult, summary?: ScanHistoryEntry) {
  db()
    .prepare(
      `INSERT INTO scans (id, kind, started_at, finished_at, duration_ms, score, nmap_used, network_json, details_json)
       VALUES (?, 'network', ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      result.id,
      result.startedAt,
      result.finishedAt,
      result.durationMs,
      result.score,
      result.nmapUsed ? 1 : 0,
      JSON.stringify(result.network),
      summary ? JSON.stringify({ summary }) : null,
    );
  const obs = db().prepare(
    `INSERT INTO observations (scan_id, mac, ip, hostname, vendor, kind, randomized_mac, is_gateway, is_self, is_new,
       ttl, os_guess, netbios_name, snmp, upnp_json, mdns_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const d of result.devices) {
    obs.run(
      result.id,
      d.mac,
      d.ip,
      d.hostname,
      d.vendor,
      d.kind,
      d.randomizedMac ? 1 : 0,
      d.isGateway ? 1 : 0,
      d.isSelf ? 1 : 0,
      d.isNew ? 1 : 0,
      d.ttl ?? null,
      d.osGuess ?? null,
      d.netbiosName ?? null,
      d.snmp ?? null,
      d.upnp ? JSON.stringify(d.upnp) : null,
      JSON.stringify(d.mdnsServices ?? []),
    );
    insertServices(result.id, d.mac, d.openPorts);
  }
  insertFindings(result.id, result.findings, result.finishedAt);
}

function writeDeepScan(r: DeepScanResult) {
  const scanId = `deep-${r.mac}-${r.finishedAt}`;
  db()
    .prepare(
      `INSERT OR REPLACE INTO scans (id, kind, target_mac, started_at, finished_at, duration_ms, nmap_used, details_json)
       VALUES (?, 'deep', ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      scanId,
      r.mac,
      r.startedAt,
      r.finishedAt,
      r.durationMs,
      r.nmap?.status === "ok" ? 1 : 0,
      JSON.stringify({
        ip: r.ip,
        ping: r.ping,
        osGuess: r.osGuess,
        udp: r.udp,
        names: r.names,
        insights: r.insights,
        nmap: r.nmap ? { status: r.nmap.status, version: r.nmap.version ?? null, note: r.nmap.note ?? null } : null,
      }),
    );
  insertServices(scanId, r.mac, r.openTcp);
  const script = db().prepare("INSERT INTO script_results (scan_id, mac, port, script_id, output) VALUES (?, ?, ?, ?, ?)");
  for (const s of r.nmap?.services ?? []) for (const x of s.scripts) script.run(scanId, r.mac, s.port, x.id, x.output);
  insertFindings(scanId, r.findings, r.finishedAt);
}

// ------------------------------------------------------------------ reading scans

function rowToPort(r: Row): OpenPort {
  return {
    port: r.port as number,
    service: r.service as string,
    banner: str(r.banner) ?? undefined,
    product: str(r.product),
    version: str(r.version),
    extrainfo: str(r.extrainfo),
    cpe: str(r.cpe),
    source: r.source as "builtin" | "nmap",
  };
}

function rowToFinding(r: Row): Finding {
  return {
    id: r.finding_key as string,
    severity: r.severity as Severity,
    category: r.category as Finding["category"],
    deviceMac: str(r.mac) ?? undefined,
    title: r.title as string,
    detail: r.detail as string,
    recommendation: r.recommendation as string,
    firstSeenAt: r.first_seen_at as string,
  };
}

function servicesFor(scanId: string): Map<string, OpenPort[]> {
  const map = new Map<string, OpenPort[]>();
  for (const r of db().prepare("SELECT * FROM services WHERE scan_id = ? ORDER BY port").all(scanId) as Row[]) {
    const mac = r.mac as string;
    map.set(mac, [...(map.get(mac) ?? []), rowToPort(r)]);
  }
  return map;
}

function findingsFor(scanId: string): Finding[] {
  return (db().prepare("SELECT * FROM findings WHERE scan_id = ?").all(scanId) as Row[]).map(rowToFinding);
}

const SEVERITY_ORDER: Severity[] = ["critical", "high", "medium", "low", "info"];
const bySeverity = (a: Finding, b: Finding) => SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity);

function readLastScan(): ScanResult | null {
  const scans = db().prepare("SELECT * FROM scans WHERE kind = 'network' ORDER BY finished_at DESC LIMIT 2").all() as Row[];
  const s = scans[0];
  if (!s || !s.network_json) return null;
  const scanId = s.id as string;
  const known = knownDevices();
  const services = servicesFor(scanId);

  // Trusting a device dismisses its "new/unidentified device" findings
  const trusted = (mac?: string) => !!mac && !!known[mac]?.trusted;
  const visible = (f: Finding) => !(f.category === "device" && trusted(f.deviceMac));

  const all = findingsFor(scanId);
  const findings = all.filter(visible);
  const prev = scans[1];
  const prevFindings = prev ? findingsFor(prev.id as string) : [];
  const prevKeys = new Set(prevFindings.map((f) => f.id));
  for (const f of findings) f.isNew = !!prev && !prevKeys.has(f.id);
  const currentKeys = new Set(all.map((f) => f.id));
  const resolvedFindings = prevFindings.filter((f) => !currentKeys.has(f.id) && visible(f));

  // Network-wide DHCP check: its own timeline, merged in while it's recent enough to trust
  const [latestCheck, prevCheck] = dhcpChecks(2);
  if (latestCheck && !isStale(latestCheck)) {
    const prevRogue = prevCheck ? dhcpFindings(prevCheck) : [];
    const current = dhcpFindings(latestCheck);
    for (const f of current) {
      const before = prevRogue.find((p) => p.id === f.id);
      f.isNew = !before;
      f.firstSeenAt = before ? prevCheck!.checkedAt : latestCheck.checkedAt;
    }
    findings.push(...current);
    resolvedFindings.push(...prevRogue.filter((p) => !current.some((c) => c.id === p.id)));
  }

  const devices: Device[] = (db().prepare("SELECT * FROM observations WHERE scan_id = ?").all(scanId) as Row[]).map((o) => {
    const mac = o.mac as string;
    const k = known[mac];
    return {
      mac,
      ip: o.ip as string,
      hostname: str(o.hostname),
      vendor: str(o.vendor),
      randomizedMac: !!o.randomized_mac,
      isGateway: !!o.is_gateway,
      isSelf: !!o.is_self,
      openPorts: services.get(mac) ?? [],
      upnp: json(o.upnp_json),
      mdnsServices: json<string[]>(o.mdns_json) ?? [],
      kind: o.kind as DeviceKind,
      ttl: (o.ttl as number | null) ?? null,
      osGuess: str(o.os_guess),
      netbiosName: str(o.netbios_name),
      snmp: str(o.snmp),
      firstSeen: k?.firstSeen ?? (s.finished_at as string),
      lastSeen: s.finished_at as string,
      trusted: k?.trusted ?? false,
      nickname: k?.nickname ?? null,
      isNew: !!o.is_new,
      riskScore: deviceRiskScore(mac, findings),
    };
  });
  const ipNum = (ip: string) => ip.split(".").reduce((a, n) => a * 256 + Number(n), 0);
  devices.sort((a, b) => Number(b.isGateway) - Number(a.isGateway) || ipNum(a.ip) - ipNum(b.ip));

  return {
    id: scanId,
    startedAt: s.started_at as string,
    finishedAt: s.finished_at as string,
    durationMs: s.duration_ms as number,
    network: JSON.parse(s.network_json as string) as NetworkInfo,
    devices,
    findings: findings.sort(bySeverity),
    resolvedFindings: resolvedFindings.sort(bySeverity),
    nmapUsed: !!s.nmap_used,
    score: scoreFindings(findings),
  };
}

function readHistory(): ScanHistoryEntry[] {
  const rows = db()
    .prepare(
      `SELECT s.id, s.finished_at, s.score, s.details_json,
              (SELECT COUNT(*) FROM observations o WHERE o.scan_id = s.id) AS device_count
       FROM scans s WHERE kind = 'network' ORDER BY finished_at DESC LIMIT 50`,
    )
    .all() as Row[];
  const counts = db().prepare("SELECT severity, COUNT(*) AS n FROM findings WHERE scan_id = ? GROUP BY severity");
  return rows.reverse().map((r) => {
    const imported = json<{ summary?: ScanHistoryEntry }>(r.details_json)?.summary;
    if (imported) return imported;
    const findingCounts: Record<Severity, number> = { critical: 0, high: 0, medium: 0, low: 0, info: 0 };
    for (const c of counts.all(r.id) as Row[]) findingCounts[c.severity as Severity] = c.n as number;
    return {
      id: r.id as string,
      finishedAt: r.finished_at as string,
      deviceCount: r.device_count as number,
      score: r.score as number,
      findingCounts,
    };
  });
}

function readDeepResults(): Record<string, DeepScanResult> {
  const rows = db()
    .prepare(
      `SELECT * FROM scans s WHERE kind = 'deep'
         AND finished_at = (SELECT MAX(finished_at) FROM scans WHERE kind = 'deep' AND target_mac = s.target_mac)`,
    )
    .all() as Row[];
  const out: Record<string, DeepScanResult> = {};
  for (const s of rows) {
    const scanId = s.id as string;
    const mac = s.target_mac as string;
    const d = JSON.parse(s.details_json as string);
    const ports = servicesFor(scanId).get(mac) ?? [];
    const scripts = db().prepare("SELECT port, script_id, output FROM script_results WHERE scan_id = ?").all(scanId) as Row[];
    const nmapServices: NmapService[] = ports
      .filter((p) => p.source === "nmap")
      .map((p) => ({
        port: p.port,
        name: p.service,
        product: p.product ?? null,
        version: p.version ?? null,
        extrainfo: p.extrainfo ?? null,
        ostype: null,
        cpe: p.cpe ?? null,
        scripts: scripts.filter((x) => x.port === p.port).map((x) => ({ id: x.script_id as string, output: x.output as string })),
      }));
    out[mac] = {
      mac,
      ip: d.ip,
      startedAt: s.started_at as string,
      finishedAt: s.finished_at as string,
      durationMs: s.duration_ms as number,
      ping: d.ping,
      osGuess: d.osGuess,
      openTcp: ports,
      udp: d.udp ?? [],
      names: d.names ?? [],
      insights: d.insights ?? [],
      findings: findingsFor(scanId).sort(bySeverity),
      nmap: d.nmap ? { ...d.nmap, note: d.nmap.note ?? undefined, services: nmapServices } : undefined,
    };
  }
  return out;
}

// ------------------------------------------------------------------ DHCP checks

function rowToDhcpCheck(r: Row): DhcpCheck {
  return {
    id: r.id as string,
    checkedAt: r.checked_at as string,
    source: r.source as DhcpCheck["source"],
    sourceMac: str(r.source_mac),
    gateway: str(r.gateway),
    servers: JSON.parse(r.servers_json as string),
  };
}

function dhcpChecks(limit: number): DhcpCheck[] {
  return (db().prepare("SELECT * FROM dhcp_checks ORDER BY checked_at DESC LIMIT ?").all(limit) as Row[]).map(rowToDhcpCheck);
}

const isStale = (c: DhcpCheck) => Date.now() - new Date(c.checkedAt).getTime() > DHCP_STALE_DAYS * 86_400_000;

function writeDhcpCheck(c: DhcpCheck) {
  db()
    .prepare("INSERT OR REPLACE INTO dhcp_checks (id, checked_at, source, source_mac, gateway, servers_json) VALUES (?, ?, ?, ?, ?, ?)")
    .run(c.id, c.checkedAt, c.source, c.sourceMac, c.gateway, JSON.stringify(c.servers));
}

// ------------------------------------------------------------------ privileged scans

function writePrivilegedScan(r: PrivilegedScanResult) {
  const scanId = `priv-${r.mac}-${r.finishedAt}`;
  db()
    .prepare(
      `INSERT OR REPLACE INTO scans (id, kind, target_mac, started_at, finished_at, duration_ms, nmap_used, details_json)
       VALUES (?, 'privileged', ?, ?, ?, ?, 1, ?)`,
    )
    .run(
      scanId,
      r.mac,
      r.startedAt,
      r.finishedAt,
      r.durationMs,
      JSON.stringify({
        ip: r.ip,
        nmapVersion: r.nmapVersion,
        command: r.command,
        os: r.os,
        udpOpenFiltered: r.udpOpenFiltered,
        dhcpServers: r.dhcpServers,
        dhcpChecked: r.dhcpChecked,
      }),
    );
  insertServices(scanId, r.mac, r.tcp);
  const udp = db().prepare(
    `INSERT OR REPLACE INTO services (scan_id, mac, proto, port, service, product, version, source)
     VALUES (?, ?, 'udp', ?, ?, ?, ?, 'nmap')`,
  );
  const script = db().prepare("INSERT INTO script_results (scan_id, mac, port, script_id, output, proto) VALUES (?, ?, ?, ?, ?, 'udp')");
  for (const u of r.udp) {
    udp.run(scanId, r.mac, u.port, u.service ?? "unknown", u.product, u.version);
    for (const x of u.scripts) script.run(scanId, r.mac, u.port, x.id, x.output);
  }
  insertFindings(scanId, r.findings, r.finishedAt);
}

function readPrivilegedResults(): Record<string, PrivilegedScanResult> {
  const rows = db()
    .prepare(
      `SELECT * FROM scans s WHERE kind = 'privileged'
         AND finished_at = (SELECT MAX(finished_at) FROM scans WHERE kind = 'privileged' AND target_mac = s.target_mac)`,
    )
    .all() as Row[];
  const out: Record<string, PrivilegedScanResult> = {};
  for (const s of rows) {
    const scanId = s.id as string;
    const mac = s.target_mac as string;
    const d = JSON.parse(s.details_json as string);
    const all = db().prepare("SELECT * FROM services WHERE scan_id = ? ORDER BY port").all(scanId) as Row[];
    const scripts = db().prepare("SELECT port, script_id, output FROM script_results WHERE scan_id = ? AND proto = 'udp'").all(scanId) as Row[];
    out[mac] = {
      mac,
      ip: d.ip,
      startedAt: s.started_at as string,
      finishedAt: s.finished_at as string,
      durationMs: s.duration_ms as number,
      nmapVersion: d.nmapVersion ?? null,
      command: d.command,
      os: d.os ?? [],
      tcp: all.filter((r) => r.proto === "tcp").map(rowToPort),
      udp: all
        .filter((r) => r.proto === "udp")
        .map((r) => ({
          port: r.port as number,
          state: "open" as const,
          service: str(r.service),
          product: str(r.product),
          version: str(r.version),
          scripts: scripts.filter((x) => x.port === r.port).map((x) => ({ id: x.script_id as string, output: x.output as string })),
        })),
      udpOpenFiltered: d.udpOpenFiltered ?? 0,
      dhcpServers: d.dhcpServers ?? [],
      dhcpChecked: !!d.dhcpChecked,
      findings: findingsFor(scanId).sort(bySeverity),
    };
  }
  return out;
}

function readPrivilegedRequests(): Record<string, PrivilegedRequest> {
  const out: Record<string, PrivilegedRequest> = {};
  for (const r of db().prepare("SELECT * FROM privileged_requests WHERE mac != ?").all(NETWORK_CHECK_KEY) as Row[]) {
    out[r.mac as string] = {
      mac: r.mac as string,
      ip: r.ip as string,
      command: r.command as string,
      outputPath: r.output_path as string,
      createdAt: r.created_at as string,
    };
  }
  return out;
}

// ------------------------------------------------------------------ one-time import of the old JSON store

const LEGACY_TITLES: [RegExp, (mac?: string) => string][] = [
  [/^Wi-Fi network has no password/, () => "wifi:open"],
  [/^Wi-Fi uses WEP/, () => "wifi:wep"],
  [/^Wi-Fi uses outdated WPA/, () => "wifi:wpa1"],
  [/^Wi-Fi uses WPA2/, () => "wifi:wpa2"],
  [/^Weak Wi-Fi signal/, () => "wifi:weak-signal"],
  [/open\/WEP network\(s\) nearby/, () => "wifi:open-nearby"],
  [/^DNS points to/, () => "network:dns-local"],
  [/^Router admin page uses plain HTTP/, (m) => `router-http:${m}`],
  [/^UPnP port forwarding/, (m) => `upnp-igd:${m}`],
  [/^New device joined/, (m) => `device-new:${m}`],
  [/^Unidentified device/, (m) => `device-unidentified:${m}`],
  [/^Camera detected/, (m) => `device-camera:${m}`],
];

function legacyFindingKey(f: Finding): string {
  if (!/^f\d+$/.test(f.id)) return f.id;
  const hit = LEGACY_TITLES.find(([re]) => re.test(f.title));
  if (hit) return hit[1](f.deviceMac);
  const port = f.detail.match(/^[\d.]+:(\d+) /)?.[1];
  if (port && f.deviceMac) return `port:${f.deviceMac}:${port}`;
  return `legacy:${f.id}:${f.deviceMac ?? ""}`;
}

function importLegacyJson() {
  const file = path.join(dataDir(), "state.json");
  if (!fs.existsSync(file)) return;
  const hasData = (db().prepare("SELECT COUNT(*) AS n FROM scans").get() as Row).n as number;
  if (hasData) return;

  const legacy = JSON.parse(fs.readFileSync(file, "utf8")) as {
    known?: Record<string, KnownDevice>;
    history?: ScanHistoryEntry[];
    lastScan?: ScanResult | null;
    deepResults?: Record<string, DeepScanResult>;
  };
  tx(db(), () => {
    const setMeta = db().prepare("UPDATE devices SET trusted = ?, nickname = ? WHERE mac = ?");
    for (const k of Object.values(legacy.known ?? {})) {
      upsertDevice(k);
      setMeta.run(k.trusted ? 1 : 0, k.nickname ?? null, k.mac);
    }
    for (const h of legacy.history ?? []) {
      if (h.id === legacy.lastScan?.id) continue;
      db()
        .prepare(
          `INSERT INTO scans (id, kind, started_at, finished_at, duration_ms, score, details_json)
           VALUES (?, 'network', ?, ?, 0, ?, ?)`,
        )
        .run(h.id, h.finishedAt, h.finishedAt, h.score, JSON.stringify({ summary: h }));
    }
    if (legacy.lastScan) {
      const ls = legacy.lastScan;
      // Old findings had per-scan ids (f1, f2…); give them the stable ids today's analyzer would use
      const findings = ls.findings.map((f) => ({ ...f, id: legacyFindingKey(f) }));
      const devices = ls.devices.map((d) => ({
        ...d,
        ttl: d.ttl ?? null,
        osGuess: d.osGuess ?? null,
        netbiosName: d.netbiosName ?? null,
        snmp: d.snmp ?? null,
      }));
      writeNetworkScan({ ...ls, devices, findings, resolvedFindings: [], nmapUsed: false });
    }
    for (const r of Object.values(legacy.deepResults ?? {})) {
      // Old results kept nmap output only in nmap.services; fold it into the structured port list
      const openTcp = r.openTcp.map((p) => {
        const n = r.nmap?.services.find((s) => s.port === p.port);
        return n ? { ...p, product: n.product, version: n.version, extrainfo: n.extrainfo, source: "nmap" as const } : p;
      });
      writeDeepScan({ ...r, openTcp });
    }
  });
  fs.renameSync(file, `${file}.migrated`);
  console.log("  Imported data/state.json into SQLite (original kept as state.json.migrated)");
}

// ------------------------------------------------------------------ public API

export const store = {
  init() {
    getDb();
    importLegacyJson();
  },
  get known() {
    return knownDevices();
  },
  get history() {
    return readHistory();
  },
  get lastScan() {
    return readLastScan();
  },
  get deepResults() {
    return readDeepResults();
  },
  hasPriorScan() {
    return latestNetworkScanId() !== null;
  },
  recordScan(result: ScanResult, known: Record<string, KnownDevice>) {
    tx(db(), () => {
      annotateFindings(result.findings, result.finishedAt);
      for (const k of Object.values(known)) upsertDevice(k);
      writeNetworkScan(result);
      prune();
    });
  },
  saveDeepResult(r: DeepScanResult) {
    tx(db(), () => {
      writeDeepScan(r);
      prune();
    });
  },
  get privilegedRequests() {
    return readPrivilegedRequests();
  },
  get privilegedResults() {
    return readPrivilegedResults();
  },
  savePrivilegedRequest(r: PrivilegedRequest) {
    db()
      .prepare("INSERT OR REPLACE INTO privileged_requests (mac, ip, command, output_path, created_at) VALUES (?, ?, ?, ?, ?)")
      .run(r.mac, r.ip, r.command, r.outputPath, r.createdAt);
  },
  deletePrivilegedRequest(mac: string) {
    db().prepare("DELETE FROM privileged_requests WHERE mac = ?").run(mac);
  },
  get dhcp(): DhcpStatus {
    const [latest] = dhcpChecks(1);
    return { latest: latest ?? null, stale: latest ? isStale(latest) : false, staleAfterDays: DHCP_STALE_DAYS };
  },
  get networkCheckRequest(): PrivilegedRequest | null {
    const r = db().prepare("SELECT * FROM privileged_requests WHERE mac = ?").get(NETWORK_CHECK_KEY) as Row | undefined;
    return r
      ? { mac: r.mac as string, ip: r.ip as string, command: r.command as string, outputPath: r.output_path as string, createdAt: r.created_at as string }
      : null;
  },
  saveDhcpCheck(c: DhcpCheck) {
    tx(db(), () => {
      writeDhcpCheck(c);
      db().prepare("DELETE FROM privileged_requests WHERE mac = ?").run(NETWORK_CHECK_KEY);
      prune();
    });
  },
  savePrivilegedResult(r: PrivilegedScanResult, dhcp?: DhcpCheck) {
    tx(db(), () => {
      if (dhcp) writeDhcpCheck(dhcp);
      writePrivilegedScan(r);
      db().prepare("DELETE FROM privileged_requests WHERE mac = ?").run(r.mac);
      prune();
    });
  },
  updateDevice(mac: string, patch: { trusted?: boolean; nickname?: string | null }) {
    const exists = db().prepare("SELECT 1 FROM devices WHERE mac = ?").get(mac);
    if (!exists) return false;
    if (patch.trusted !== undefined) db().prepare("UPDATE devices SET trusted = ? WHERE mac = ?").run(patch.trusted ? 1 : 0, mac);
    if (patch.nickname !== undefined) db().prepare("UPDATE devices SET nickname = ? WHERE mac = ?").run(patch.nickname?.trim() || null, mac);
    return true;
  },
};
