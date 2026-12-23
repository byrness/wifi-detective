import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { dataDir, getDb, tx } from "./db.ts";
import { deviceRiskScore, newDeviceFinding, scoreFindings } from "./scanner/analyze.ts";
import { isStaleDeviceScan, stillStands } from "./scanner/merge.ts";
import { usageHistory } from "../shared/usage.ts";
import { dhcpFindings, NETWORK_CHECK_KEY } from "./scanner/privileged.ts";
import type {
  DeviceLink,
  AutoScanHours,
  ConnectionCheck,
  DeepScanResult,
  DhcpCheck,
  DhcpStatus,
  Device,
  DeviceKind,
  DeviceTimeline,
  Finding,
  HealthHours,
  NetworkHealth,
  NetworkInfo,
  ConnectionStatus,
  NetworkSummary,
  NetworkView,
  NewScan,
  NmapService,
  OpenPort,
  PrivilegedRequest,
  PrivilegedScanResult,
  ScanHistoryEntry,
  ScanResult,
  Settings,
  Severity,
  SpeedTest,
  UsageHistory,
  UsageReading,
  TrustScope,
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
  /** Seen on this network before. Without it the device is new here, even if it's known from another network. */
  seenHere?: boolean;
  /** Whether it still needs someone to look at it, as a device that joined later. Null if it was there from the start */
  review?: "needed" | "done" | null;
  /** Your own choice of type */
  kind?: DeviceKind | null;
  note?: string | null;
}

/**
 * What a scan found about its network. The router and address range decide which network it is. The Wi-Fi name (only
 * known when the user has turned that on) and the router's own name are labels.
 */
export interface NetworkIdentity {
  routerMac: string | null;
  cidr: string;
  wifiName: string | null;
  routerName: string | null;
}

const KEEP_SCANS = 100; // always keep at least this many network scans…
const KEEP_DAYS = 90; // …and everything newer than this
const KEEP_USAGE_DAYS = 32; // the longest chart, and the part day before it
const KEEP_SIGNAL_DAYS = 30; // readings can be taken every minute, so they're kept for less time than scans
const DHCP_STALE_DAYS = 7; // older DHCP checks no longer count toward findings or the score

type Row = Record<string, string | number | null>;
const db = () => getDb();
const str = (v: unknown) => (v === null || v === undefined ? null : String(v));
const json = <T>(v: unknown): T | undefined => (typeof v === "string" ? (JSON.parse(v) as T) : undefined);

// ------------------------------------------------------------------ devices

/**
 * Every device ever seen, as it stands on one network: when it was first seen there, and the trust and nickname that
 * apply there. Names a device announces are remembered across networks.
 */
function knownDevices(networkId: string | null): Record<string, KnownDevice> {
  const separate = settings().trustScope === "network";
  const rows = db()
    .prepare(
      `SELECT d.mac, d.last_ip, d.hostname, d.upnp_name, d.first_seen AS any_first_seen, d.last_seen AS any_last_seen,
              d.trusted AS shared_trusted, d.nickname AS shared_nickname, d.kind, d.note,
              n.first_seen, n.last_seen, n.trusted, n.nickname, n.review, n.mac IS NOT NULL AS seen_here
       FROM devices d LEFT JOIN network_devices n ON n.mac = d.mac AND n.network_id = ?`,
    )
    .all(networkId) as Row[];
  const out: Record<string, KnownDevice> = {};
  for (const r of rows) {
    const here = !!r.seen_here;
    const own = separate && here;
    out[r.mac as string] = {
      mac: r.mac as string,
      firstSeen: (here ? r.first_seen : r.any_first_seen) as string,
      lastSeen: (here ? r.last_seen : r.any_last_seen) as string,
      lastIp: (r.last_ip as string) ?? "",
      trusted: !!(own ? r.trusted : r.shared_trusted),
      nickname: str(own ? r.nickname : r.shared_nickname),
      hostname: str(r.hostname),
      upnpName: str(r.upnp_name),
      seenHere: here,
      review: (r.review as KnownDevice["review"]) ?? null,
      kind: (r.kind as DeviceKind | null) ?? null,
      note: str(r.note),
    };
  }
  return out;
}

/** A device's record on one network. A device new to the network starts with the trust and nickname it has elsewhere. */
function upsertNetworkDevice(networkId: string, k: KnownDevice, needsReview: boolean) {
  db()
    .prepare(
      `INSERT INTO network_devices (network_id, mac, first_seen, last_seen, trusted, nickname, updated_at, review)
       SELECT ?, ?, ?, ?, COALESCE(d.trusted, ?), d.nickname, d.updated_at, ? FROM (SELECT 1) LEFT JOIN devices d ON d.mac = ?
       ON CONFLICT (network_id, mac) DO UPDATE SET last_seen = excluded.last_seen`,
    )
    .run(networkId, k.mac, k.firstSeen, k.lastSeen, k.trusted ? 1 : 0, needsReview ? "needed" : null, k.mac);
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
    `INSERT OR REPLACE INTO services (scan_id, mac, proto, port, service, banner, product, version, extrainfo, cpe, source, ipv6)
     VALUES (?, ?, 'tcp', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const p of ports) {
    stmt.run(scanId, mac, p.port, p.service, p.banner ?? null, p.product ?? null, p.version ?? null, p.extrainfo ?? null, p.cpe ?? null, p.source ?? "builtin", p.ipv6 ?? null);
  }
}

function insertFindings(scanId: string, findings: Finding[], now: string) {
  const stmt = db().prepare(
    `INSERT OR REPLACE INTO findings (scan_id, finding_key, severity, category, mac, title, detail, recommendation, first_seen_at, basis, subject)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const f of findings) {
    stmt.run(scanId, f.id, f.severity, f.category, f.deviceMac ?? null, f.title, f.detail, f.recommendation, f.firstSeenAt ?? now, f.basis ?? null, f.subject ?? null);
  }
}

function latestNetworkScanId(networkId: string | null): string | null {
  const r = db()
    .prepare("SELECT id FROM scans WHERE kind = 'network' AND network_id IS ? ORDER BY finished_at DESC LIMIT 1")
    .get(networkId) as Row | undefined;
  return r ? (r.id as string) : null;
}

type Connection = Pick<NetworkIdentity, "routerMac" | "cidr">;
/** The network this Mac is on: null when it's on none, undefined until the server has looked */
let connection: Connection | null | undefined;

/**
 * The saved network this Mac is on now, or null if it's on a network that hasn't been scanned, or none. Until the
 * server has looked, the network of the latest scan.
 */
function currentNetworkId(): string | null {
  if (connection === null) return null;
  if (connection) return findNetwork(connection);
  const r = db().prepare("SELECT network_id FROM scans WHERE kind = 'network' ORDER BY finished_at DESC LIMIT 1").get() as Row | undefined;
  return r ? str(r.network_id) : null;
}

/** Mark each finding new or carry forward when it was first seen (only across consecutive scans of the same network). */
function annotateFindings(findings: Finding[], now: string, networkId: string) {
  const prevId = latestNetworkScanId(networkId);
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

/** Each network keeps its own last 100 scans or 90 days, so a busy network can't push out a quieter one's history. */
function prune() {
  const cutoff = new Date(Date.now() - KEEP_DAYS * 86_400_000).toISOString();
  db()
    .prepare(
      `DELETE FROM scans WHERE kind = 'network' AND finished_at < ?
         AND id NOT IN (SELECT id FROM (SELECT id, ROW_NUMBER() OVER (PARTITION BY network_id ORDER BY finished_at DESC) AS n
                                        FROM scans WHERE kind = 'network') WHERE n <= ?)`,
    )
    .run(cutoff, KEEP_SCANS);
  // Old deep scans go too, but always keep the latest one per device on each network
  db()
    .prepare(
      `DELETE FROM scans WHERE kind IN ('deep', 'privileged') AND finished_at < ?
         AND id NOT IN (SELECT id FROM (SELECT id, ROW_NUMBER() OVER (PARTITION BY kind, target_mac, network_id ORDER BY finished_at DESC) AS n
                                        FROM scans WHERE kind IN ('deep', 'privileged')) WHERE n = 1)`,
    )
    .run(cutoff);
  db()
    .prepare(
      `DELETE FROM dhcp_checks WHERE checked_at < ?
         AND id NOT IN (SELECT id FROM (SELECT id, ROW_NUMBER() OVER (PARTITION BY network_id ORDER BY checked_at DESC) AS n
                                        FROM dhcp_checks) WHERE n = 1)`,
    )
    .run(cutoff);
}

function writeNetworkScan(result: NewScan, summary?: ScanHistoryEntry) {
  db()
    .prepare(
      `INSERT INTO scans (id, kind, started_at, finished_at, duration_ms, score, nmap_used, network_json, details_json, network_id)
       VALUES (?, 'network', ?, ?, ?, ?, ?, ?, ?, ?)`,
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
      result.networkId || null,
    );
  const obs = db().prepare(
    `INSERT INTO observations (scan_id, mac, ip, hostname, vendor, kind, randomized_mac, is_gateway, is_self, is_new,
       ttl, os_guess, netbios_name, snmp, upnp_json, mdns_json, ipv6_json, link_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const d of result.devices) {
    obs.run(
      result.id,
      d.mac,
      d.ip,
      d.hostname,
      d.vendor,
      d.autoKind ?? d.kind,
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
      d.ipv6?.length ? JSON.stringify(d.ipv6) : null,
      d.link ? JSON.stringify(d.link) : null,
    );
    insertServices(result.id, d.mac, d.openPorts);
  }
  insertFindings(result.id, result.findings, result.finishedAt);
}

function writeDeepScan(r: DeepScanResult, networkId: string | null) {
  const scanId = `deep-${r.mac}-${r.finishedAt}`;
  db()
    .prepare(
      `INSERT OR REPLACE INTO scans (id, kind, target_mac, started_at, finished_at, duration_ms, nmap_used, details_json, network_id)
       VALUES (?, 'deep', ?, ?, ?, ?, ?, ?, ?)`,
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
      networkId,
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
    ...(r.ipv6 ? { ipv6: r.ipv6 as "also" | "only" } : {}),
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
    ...(r.basis !== null && { basis: r.basis as string }),
    ...(r.subject !== null && { subject: r.subject as string }),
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

/** One device as a scan saw it, with what you've said about it since. */
function rowToDevice(o: Row, seenAt: string, k: KnownDevice | undefined, openPorts: OpenPort[], findings: Finding[]): Device {
  const mac = o.mac as string;
  const trusted = k?.trusted ?? false;
  const autoKind = o.kind as DeviceKind;
  return {
    mac,
    ip: o.ip as string,
    ipv6: json<string[]>(o.ipv6_json) ?? [],
    hostname: str(o.hostname),
    vendor: str(o.vendor),
    randomizedMac: !!o.randomized_mac,
    isGateway: !!o.is_gateway,
    isSelf: !!o.is_self,
    openPorts,
    upnp: json(o.upnp_json),
    mdnsServices: json<string[]>(o.mdns_json) ?? [],
    link: json(o.link_json),
    kind: k?.kind ?? autoKind,
    autoKind,
    ttl: (o.ttl as number | null) ?? null,
    osGuess: str(o.os_guess),
    netbiosName: str(o.netbios_name),
    snmp: str(o.snmp),
    firstSeen: k?.firstSeen ?? seenAt,
    lastSeen: seenAt,
    trusted,
    nickname: k?.nickname ?? null,
    note: k?.note ?? null,
    isNew: !trusted && k?.review !== "done" && (k?.review === "needed" || !!o.is_new),
    riskScore: deviceRiskScore(mac, findings),
  };
}

/** Devices this network has seen before that aren't in the given list, as they were when last seen. */
function offlineDevices(networkId: string | null, known: Record<string, KnownDevice>, present: Set<string>): Device[] {
  const last = db().prepare(
    `SELECT o.*, s.finished_at FROM observations o JOIN scans s ON s.id = o.scan_id
     WHERE o.mac = ? AND s.network_id IS ? ORDER BY s.finished_at DESC LIMIT 1`,
  );
  const out: Device[] = [];
  for (const k of Object.values(known)) {
    if (!k.seenHere || present.has(k.mac)) continue;
    const o = last.get(k.mac, networkId) as Row | undefined;
    if (!o) continue;
    const ports = servicesFor(o.scan_id as string).get(k.mac) ?? [];
    out.push({ ...rowToDevice(o, o.finished_at as string, k, ports, []), isNew: k.review === "needed" && !k.trusted, isSelf: false, isGateway: false, offline: true });
  }
  return out.sort((a, b) => b.lastSeen.localeCompare(a.lastSeen));
}

/** Findings from each device's latest deep and privileged scan that a newer network scan hasn't overruled. */
function deviceScanFindings(networkId: string | null, scan: { finishedAt: string; nmapUsed: boolean }, devices: Device[]): Finding[] {
  const rows = db()
    .prepare(
      `SELECT id, kind, target_mac, finished_at FROM
         (SELECT *, ROW_NUMBER() OVER (PARTITION BY kind, target_mac ORDER BY finished_at DESC) AS n
          FROM scans WHERE kind IN ('deep', 'privileged') AND network_id IS ?)
       WHERE n = 1 ORDER BY finished_at DESC`,
    )
    .all(networkId) as Row[];
  const earlier = db().prepare(
    `SELECT MIN(f.first_seen_at) AS first FROM findings f JOIN scans s ON s.id = f.scan_id
     WHERE f.finding_key = ? AND s.network_id IS ? AND s.finished_at < ?`,
  );
  const out = new Map<string, Finding>();
  for (const s of rows) {
    const at = s.finished_at as string;
    const device = devices.find((d) => d.mac === s.target_mac);
    if (!device || isStaleDeviceScan(at)) continue;
    for (const f of findingsFor(s.id as string)) {
      if (out.has(f.id) || !stillStands(f, at, device, scan)) continue;
      const first = str((earlier.get(f.id, networkId, at) as Row).first);
      out.set(f.id, { ...f, firstSeenAt: first ?? f.firstSeenAt, isNew: !first && at > scan.finishedAt, from: { scan: s.kind as "deep" | "privileged", at } });
    }
  }
  return [...out.values()];
}

const basisOf = (f: Finding) => f.basis ?? null;

/** Splits off the findings you've accepted. One whose severity or facts have changed since counts again. */
function splitAccepted(networkId: string | null, all: Finding[]): { findings: Finding[]; accepted: Finding[] } {
  const rows = new Map((db().prepare("SELECT * FROM accepted_findings WHERE network_id IS ?").all(networkId) as Row[]).map((r) => [r.finding_key as string, r]));
  const findings: Finding[] = [];
  const accepted: Finding[] = [];
  for (const f of all) {
    const a = rows.get(f.id);
    if (!a) findings.push(f);
    else if (a.severity === f.severity && str(a.basis) === basisOf(f)) accepted.push({ ...f, isNew: false, accepted: { at: a.accepted_at as string, note: str(a.note) } });
    else findings.push({ ...f, changedSinceAccepted: true });
  }
  return { findings, accepted };
}

function readLastScan(networkId: string | null): ScanResult | null {
  const scans = db()
    .prepare("SELECT * FROM scans WHERE kind = 'network' AND network_id IS ? ORDER BY finished_at DESC LIMIT 2")
    .all(networkId) as Row[];
  const s = scans[0];
  if (!s || !s.network_json) return null;
  const scanId = s.id as string;
  const finishedAt = s.finished_at as string;
  const nmapUsed = !!s.nmap_used;
  const known = knownDevices(networkId);
  const services = servicesFor(scanId);
  const devices = (db().prepare("SELECT * FROM observations WHERE scan_id = ?").all(scanId) as Row[]).map((o) =>
    rowToDevice(o, finishedAt, known[o.mac as string], services.get(o.mac as string) ?? [], []),
  );
  const offline = offlineDevices(networkId, known, new Set(devices.map((d) => d.mac)));

  // Trusting a device dismisses its "new/unidentified device" findings, and reviewing it dismisses "new"
  const visible = (f: Finding) => {
    if (f.id === "wifi:weak-signal") return false; // saved by older versions; it's on the Health page now
    const k = f.deviceMac ? known[f.deviceMac] : undefined;
    if (f.category !== "device" || !k) return true;
    if (k.trusted || (k.review === "done" && f.id.startsWith("device-new:"))) return false;
    return !(k.kind && k.kind !== "camera" && f.id.startsWith("device-camera:"));
  };

  const prev = scans[1];
  const prevFindings = prev ? findingsFor(prev.id as string) : [];
  const prevKeys = new Set(prevFindings.map((f) => f.id));
  const current = findingsFor(scanId);
  for (const f of current) {
    f.isNew = !!prev && !prevKeys.has(f.id);
    // A device that comes and goes is only news the first time
    if (f.id.startsWith("device-new:")) f.isNew &&= (known[f.deviceMac!]?.firstSeen ?? finishedAt) >= (s.started_at as string);
  }
  const has = new Set(current.map((f) => f.id));
  for (const f of deviceScanFindings(networkId, { finishedAt, nmapUsed }, devices)) if (!has.has(f.id)) current.push(f);
  // A new device stays flagged until you've looked, even after it leaves
  for (const d of offline) if (d.isNew) current.push({ ...newDeviceFinding(d, true), firstSeenAt: d.firstSeen, isNew: false });

  const currentKeys = new Set(current.map((f) => f.id));
  const resolvedFindings = prevFindings.filter((f) => !currentKeys.has(f.id) && visible(f));

  // Network-wide DHCP check: its own timeline, merged in while it's recent enough to trust
  const [latestCheck, prevCheck] = dhcpChecks(2, networkId);
  if (latestCheck && !isStale(latestCheck)) {
    const prevRogue = prevCheck ? dhcpFindings(prevCheck) : [];
    const rogue = dhcpFindings(latestCheck);
    for (const f of rogue) {
      const before = prevRogue.find((p) => p.id === f.id);
      f.isNew = !before;
      f.firstSeenAt = before ? prevCheck!.checkedAt : latestCheck.checkedAt;
    }
    current.push(...rogue);
    resolvedFindings.push(...prevRogue.filter((p) => !rogue.some((c) => c.id === p.id)));
  }

  const { findings, accepted } = splitAccepted(networkId, current.filter(visible));
  for (const d of [...devices, ...offline]) d.riskScore = deviceRiskScore(d.mac, findings);
  // Devices with only an IPv6 address go last
  const ipNum = (ip: string) => (ip.includes(":") ? 2 ** 32 : ip.split(".").reduce((a, n) => a * 256 + Number(n), 0));
  devices.sort((a, b) => Number(b.isGateway) - Number(a.isGateway) || ipNum(a.ip) - ipNum(b.ip));

  return {
    id: scanId,
    networkId: (s.network_id as string) ?? "",
    startedAt: s.started_at as string,
    finishedAt,
    durationMs: s.duration_ms as number,
    network: JSON.parse(s.network_json as string) as NetworkInfo,
    devices,
    offlineDevices: offline,
    findings: findings.sort(bySeverity),
    acceptedFindings: accepted.sort(bySeverity),
    resolvedFindings: resolvedFindings.sort(bySeverity),
    nmapUsed,
    score: scoreFindings(findings),
  };
}

/** Keeps the history chart's latest score the same as the dashboard's, which also counts what you've trusted or accepted. */
function saveScore(networkId: string | null) {
  const scan = readLastScan(networkId);
  if (scan) db().prepare("UPDATE scans SET score = ? WHERE id = ?").run(scan.score, scan.id);
}

/**
 * What's worth interrupting someone for after a scan: new findings of medium severity or worse. Leaves out any that
 * this network has had in the last 30 days, so a device that sleeps doesn't raise the same alarm each time it wakes.
 */
function newsIn(scan: ScanResult): Finding[] {
  const since = new Date(Date.parse(scan.finishedAt) - 30 * 86_400_000).toISOString();
  const before = db().prepare(
    `SELECT 1 FROM findings f JOIN scans s ON s.id = f.scan_id
     WHERE f.finding_key = ? AND s.network_id = ? AND s.id != ? AND s.finished_at >= ? LIMIT 1`,
  );
  return scan.findings.filter((f) => f.isNew && ["critical", "high", "medium"].includes(f.severity) && !before.get(f.id, scan.networkId, scan.id, since));
}

const DAY = 86_400_000;

function deviceTimeline(networkId: string, mac: string): DeviceTimeline | null {
  const rows = db()
    .prepare(
      `SELECT s.id, s.finished_at, o.ip, o.is_new FROM scans s LEFT JOIN observations o ON o.scan_id = s.id AND o.mac = ?
       WHERE s.kind = 'network' AND s.network_id = ? AND s.network_json IS NOT NULL ORDER BY s.finished_at`,
    )
    .all(mac, networkId) as Row[];
  const start = rows.findIndex((r) => r.ip !== null);
  if (start < 0) return null;
  const portRows = db()
    .prepare(
      `SELECT v.scan_id, v.port, v.service FROM services v JOIN scans s ON s.id = v.scan_id
       WHERE v.mac = ? AND s.network_id = ? AND s.kind = 'network' AND v.proto = 'tcp' ORDER BY v.port`,
    )
    .all(mac, networkId) as Row[];
  const portsIn = new Map<string, Map<number, string>>();
  for (const p of portRows) {
    const id = p.scan_id as string;
    if (!portsIn.has(id)) portsIn.set(id, new Map());
    portsIn.get(id)!.set(p.port as number, p.service as string);
  }

  const events: DeviceTimeline["events"] = [];
  const name = ([port, service]: [number, string]) => `${service} (port ${port})`;
  let last: Row | null = null;
  for (const r of rows.slice(start)) {
    if (r.ip === null) continue;
    const at = r.finished_at as string;
    const ports = portsIn.get(r.id as string) ?? new Map<number, string>();
    if (!last) {
      if (r.is_new) events.push({ at, text: `First seen, at ${r.ip}` });
    } else {
      const away = Math.floor((Date.parse(at) - Date.parse(last.finished_at as string)) / DAY);
      const missed = rows.some((x) => x.ip === null && (x.finished_at as string) > (last!.finished_at as string) && (x.finished_at as string) < at);
      if (away >= 1 && missed) events.push({ at, text: `Answered again after ${away === 1 ? "a day" : `${away} days`} away` });
      if (r.ip !== last.ip) events.push({ at, text: `Address changed from ${last.ip} to ${r.ip}` });
      const old = portsIn.get(last.id as string) ?? new Map<number, string>();
      const opened = [...ports].filter(([p]) => !old.has(p));
      const closed = [...old].filter(([p]) => !ports.has(p));
      if (opened.length) events.push({ at, text: `Opened ${opened.map(name).join(", ")}` });
      if (closed.length) events.push({ at, text: `Closed ${closed.map(name).join(", ")}` });
    }
    last = r;
  }
  return { scans: rows.slice(start).map((r) => ({ at: r.finished_at as string, seen: r.ip !== null })), events: events.reverse().slice(0, 50) };
}

function readHistory(networkId: string | null): ScanHistoryEntry[] {
  const rows = db()
    .prepare(
      `SELECT s.id, s.finished_at, s.score, s.details_json,
              (SELECT COUNT(*) FROM observations o WHERE o.scan_id = s.id) AS device_count
       FROM scans s WHERE kind = 'network' AND network_id IS ? ORDER BY finished_at DESC LIMIT 50`,
    )
    .all(networkId) as Row[];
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

function readDeepResults(networkId: string | null): Record<string, DeepScanResult> {
  const rows = db()
    .prepare(
      `SELECT * FROM scans s WHERE kind = 'deep' AND network_id IS ?
         AND finished_at = (SELECT MAX(finished_at) FROM scans WHERE kind = 'deep' AND target_mac = s.target_mac AND network_id IS s.network_id)`,
    )
    .all(networkId) as Row[];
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

function dhcpChecks(limit: number, networkId: string | null): DhcpCheck[] {
  return (db().prepare("SELECT * FROM dhcp_checks WHERE network_id IS ? ORDER BY checked_at DESC LIMIT ?").all(networkId, limit) as Row[]).map(
    rowToDhcpCheck,
  );
}

function dhcpStatus(networkId: string | null): DhcpStatus {
  const [latest] = dhcpChecks(1, networkId);
  return { latest: latest ?? null, stale: latest ? isStale(latest) : false, staleAfterDays: DHCP_STALE_DAYS };
}

const isStale = (c: DhcpCheck) => Date.now() - new Date(c.checkedAt).getTime() > DHCP_STALE_DAYS * 86_400_000;

function writeDhcpCheck(c: DhcpCheck, networkId: string | null) {
  db()
    .prepare(
      "INSERT OR REPLACE INTO dhcp_checks (id, checked_at, source, source_mac, gateway, servers_json, network_id) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .run(c.id, c.checkedAt, c.source, c.sourceMac, c.gateway, JSON.stringify(c.servers), networkId);
}

// ------------------------------------------------------------------ privileged scans

function writePrivilegedScan(r: PrivilegedScanResult, networkId: string | null) {
  const scanId = `priv-${r.mac}-${r.finishedAt}`;
  db()
    .prepare(
      `INSERT OR REPLACE INTO scans (id, kind, target_mac, started_at, finished_at, duration_ms, nmap_used, details_json, network_id)
       VALUES (?, 'privileged', ?, ?, ?, ?, 1, ?, ?)`,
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
      networkId,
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

function readPrivilegedResults(networkId: string | null): Record<string, PrivilegedScanResult> {
  const rows = db()
    .prepare(
      `SELECT * FROM scans s WHERE kind = 'privileged' AND network_id IS ?
         AND finished_at = (SELECT MAX(finished_at) FROM scans WHERE kind = 'privileged' AND target_mac = s.target_mac AND network_id IS s.network_id)`,
    )
    .all(networkId) as Row[];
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
      writeNetworkScan({ ...ls, networkId: "", devices, findings, resolvedFindings: [], nmapUsed: false });
    }
    for (const r of Object.values(legacy.deepResults ?? {})) {
      // Old results kept nmap output only in nmap.services; fold it into the structured port list
      const openTcp = r.openTcp.map((p) => {
        const n = r.nmap?.services.find((s) => s.port === p.port);
        return n ? { ...p, product: n.product, version: n.version, extrainfo: n.extrainfo, source: "nmap" as const } : p;
      });
      writeDeepScan({ ...r, openTcp }, null);
    }
  });
  fs.renameSync(file, `${file}.migrated`);
  console.log("  Imported data/state.json into SQLite (original kept as state.json.migrated)");
}

// ------------------------------------------------------------------ networks

function readNetworks(): NetworkSummary[] {
  const names = new Map<string, string[]>();
  for (const r of db().prepare("SELECT network_id, wifi_name FROM network_wifi_names ORDER BY first_seen").all() as Row[]) {
    const id = r.network_id as string;
    names.set(id, [...(names.get(id) ?? []), r.wifi_name as string]);
  }
  return (
    db()
      .prepare(
        `SELECT n.*, (SELECT COUNT(*) FROM scans s WHERE s.network_id = n.id AND s.kind = 'network') AS scan_count
         FROM networks n ORDER BY last_seen DESC`,
      )
      .all() as Row[]
  ).map((r) => ({
    id: r.id as string,
    name: r.name as string,
    nameSource: r.name_source as NetworkSummary["nameSource"],
    wifiNames: names.get(r.id as string) ?? [],
    routerMac: str(r.router_mac),
    routerName: str(r.router_name),
    routerModel: str(r.router_model),
    cidr: r.cidr as string,
    firstSeen: r.first_seen as string,
    lastSeen: r.last_seen as string,
    scanCount: r.scan_count as number,
    autoScanHours: r.auto_scan_hours as AutoScanHours,
  }));
}

/** The saved network on this router and address range, if any. Wi-Fi names play no part, so a router's bands stay together. */
function findNetwork(id: Pick<NetworkIdentity, "routerMac" | "cidr">): string | null {
  const r = db()
    .prepare(`SELECT id FROM networks WHERE router_mac IS ? AND cidr = ? ORDER BY last_seen DESC LIMIT 1`)
    .get(id.routerMac, id.cidr) as Row | undefined;
  return r ? (r.id as string) : null;
}

/** "192.0.2.x" for an ordinary home range, or the range itself */
const rangeLabel = (cidr: string) => (cidr.endsWith(".0/24") ? cidr.replace(/\.0\/24$/, ".x") : cidr);

/** An automatic name: the Wi-Fi name, else the router's. Adds the address range if another network already has it. */
function automaticName(id: NetworkIdentity, except: string | null): string {
  const base = id.wifiName ?? (id.routerName ? `${id.routerName} network` : `Network ${rangeLabel(id.cidr)}`);
  const taken = db().prepare("SELECT 1 FROM networks WHERE name = ? AND id IS NOT ?").get(base, except);
  return taken && id.cidr !== "unknown" ? `${base} (${rangeLabel(id.cidr)})` : base;
}

/**
 * Finds the network for a scan by its router and address range, saving it the first time. A Wi-Fi name seen with it
 * is kept as a label. Automatic names can improve (a router's name becomes the first Wi-Fi name seen); a name the
 * user gave is never changed.
 */
function networkFor(id: NetworkIdentity, now: string): string {
  const found = findNetwork(id);
  if (!found) {
    const networkId = randomUUID();
    db()
      .prepare(
        "INSERT INTO networks (id, name, name_source, router_mac, router_name, cidr, first_seen, last_seen) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(networkId, automaticName(id, null), id.wifiName ? "wifi" : "router", id.routerMac, id.routerName, id.cidr, now, now);
    if (id.wifiName) addWifiName(networkId, id.wifiName, now);
    return networkId;
  }
  db().prepare("UPDATE networks SET last_seen = ?, router_name = COALESCE(?, router_name) WHERE id = ?").run(now, id.routerName, found);
  if (id.wifiName) {
    addWifiName(found, id.wifiName, now);
    const n = db().prepare("SELECT name_source FROM networks WHERE id = ?").get(found) as Row;
    if (n.name_source === "router") {
      db().prepare("UPDATE networks SET name = ?, name_source = 'wifi' WHERE id = ?").run(automaticName(id, found), found);
    }
  }
  return found;
}

function addWifiName(networkId: string, wifiName: string, now: string) {
  db()
    .prepare(
      `INSERT INTO network_wifi_names (network_id, wifi_name, first_seen, last_seen) VALUES (?, ?, ?, ?)
       ON CONFLICT (network_id, wifi_name) DO UPDATE SET last_seen = excluded.last_seen`,
    )
    .run(networkId, wifiName, now, now);
}

/** Gives a network a name of the user's, or, with null, goes back to its automatic name. Never changes which network it is. */
function renameNetwork(networkId: string, name: string | null): boolean {
  const n = db().prepare("SELECT * FROM networks WHERE id = ?").get(networkId) as Row | undefined;
  if (!n) return false;
  if (name !== null) {
    db().prepare("UPDATE networks SET name = ?, name_source = 'user' WHERE id = ?").run(name, networkId);
    return true;
  }
  const wifi = db()
    .prepare("SELECT wifi_name FROM network_wifi_names WHERE network_id = ? ORDER BY first_seen LIMIT 1")
    .get(networkId) as Row | undefined;
  const id = { routerMac: str(n.router_mac), cidr: n.cidr as string, wifiName: str(wifi?.wifi_name), routerName: str(n.router_name) };
  db()
    .prepare("UPDATE networks SET name = ?, name_source = ? WHERE id = ?")
    .run(automaticName(id, networkId), id.wifiName ? "wifi" : "router", networkId);
  return true;
}

/** The router's best name, as a device on a network: what you called it, then what it calls itself, then its maker. */
export const routerName = (r: { nickname?: string | null; upnpName?: string | null; hostname?: string | null; vendor?: string | null }) =>
  r.nickname ?? r.upnpName ?? r.hostname ?? r.vendor?.split(/[ ,]/)[0] ?? null;

/**
 * Scans saved before networks existed, or imported from the old JSON store, have none. They're all from one
 * network, so they become one, named after the router in the latest of them.
 */
function adoptUnassignedScans() {
  const latest = db()
    .prepare("SELECT id, finished_at, network_json FROM scans WHERE kind = 'network' AND network_id IS NULL ORDER BY finished_at DESC LIMIT 1")
    .get() as Row | undefined;
  const any = db().prepare("SELECT MIN(started_at) AS first FROM scans WHERE network_id IS NULL").get() as Row;
  if (!latest && !any.first) return;
  const net = json<{ cidr?: string; gateway?: string }>(latest?.network_json) ?? {};
  const router = latest
    ? (db()
        .prepare(
          `SELECT o.mac, o.vendor, d.nickname, d.upnp_name, d.hostname FROM observations o LEFT JOIN devices d ON d.mac = o.mac
           WHERE o.scan_id = ? AND o.is_gateway = 1`,
        )
        .get(latest.id) as Row | undefined)
    : undefined;
  const now = (latest?.finished_at as string) ?? (any.first as string);
  tx(db(), () => {
    const networkId = networkFor(
      {
        routerMac: str(router?.mac),
        cidr: net.cidr ?? "unknown",
        wifiName: null,
        routerName: router ? routerName({ nickname: str(router.nickname), upnpName: str(router.upnp_name), hostname: str(router.hostname), vendor: str(router.vendor) }) : null,
      },
      now,
    );
    db().prepare("UPDATE networks SET first_seen = MIN(first_seen, ?) WHERE id = ?").run(any.first ?? now, networkId);
    db().prepare("UPDATE scans SET network_id = ? WHERE network_id IS NULL").run(networkId);
    db().prepare("UPDATE dhcp_checks SET network_id = ? WHERE network_id IS NULL").run(networkId);
    // Every device seen so far was seen on this network
    db()
      .prepare(
        `INSERT OR IGNORE INTO network_devices (network_id, mac, first_seen, last_seen, trusted, nickname, updated_at)
         SELECT ?, mac, first_seen, last_seen, trusted, nickname, updated_at FROM devices`,
      )
      .run(networkId);
  });
}

/** Networks saved before the router's name was kept get it from their latest scan. */
function fillRouterNames() {
  const rows = db()
    .prepare(
      `SELECT n.id, o.vendor, d.nickname, d.upnp_name, d.hostname FROM networks n
       JOIN observations o ON o.is_gateway = 1 AND o.scan_id = (SELECT id FROM scans WHERE network_id = n.id AND kind = 'network' ORDER BY finished_at DESC LIMIT 1)
       LEFT JOIN devices d ON d.mac = o.mac
       WHERE n.router_name IS NULL`,
    )
    .all() as Row[];
  for (const r of rows) {
    const name = routerName({ nickname: str(r.nickname), upnpName: str(r.upnp_name), hostname: str(r.hostname), vendor: str(r.vendor) });
    if (name) db().prepare("UPDATE networks SET router_name = ? WHERE id = ?").run(name, r.id);
  }
}

// ------------------------------------------------------------------ health

/** How long each point on the signal chart covers, for each length of time it can show */
const SIGNAL_STEP_MINUTES: Record<HealthHours, number> = { 24: 10, 168: 60, 720: 240 };

/** Scans record the signal too, so the chart includes those from before readings were taken between them. */
const SIGNALS = `
  WITH signals AS (
    SELECT at, signal_dbm AS dbm FROM signal_readings WHERE network_id = :id
    UNION ALL
    SELECT finished_at, json_extract(network_json, '$.wifi.signalDbm') FROM scans WHERE kind = 'network' AND network_id = :id
  )`;

/** How often each device's signal was weak in the last few scans that read it. One weak reading may only be a phone in a pocket. */
function weakSignals(networkId: string): NetworkHealth["weakSignals"] {
  const rows = db()
    .prepare(
      `SELECT mac, link_json FROM observations WHERE link_json IS NOT NULL AND scan_id IN
         (SELECT s.id FROM scans s WHERE s.network_id = ? AND s.kind = 'network'
            AND EXISTS (SELECT 1 FROM observations o WHERE o.scan_id = s.id AND o.link_json IS NOT NULL)
          ORDER BY s.finished_at DESC LIMIT ${WEAK_SCANS})`,
    )
    .all(networkId) as Row[];
  const out: NetworkHealth["weakSignals"] = {};
  for (const r of rows) {
    const strength = json<DeviceLink>(r.link_json)?.strength;
    if (!strength) continue;
    const n = (out[r.mac as string] ??= { weak: 0, readings: 0 });
    n.readings++;
    if (strength === "weak") n.weak++;
  }
  return Object.fromEntries(Object.entries(out).filter(([, n]) => n.weak));
}

const WEAK_SCANS = 5;

function readHealth(networkId: string, hours: HealthHours): NetworkHealth {
  const stepMinutes = SIGNAL_STEP_MINUTES[hours];
  const since = new Date(Date.now() - hours * 3_600_000).toISOString();
  const points = db()
    .prepare(
      `${SIGNALS} SELECT CAST(strftime('%s', at) AS INTEGER) / CAST(:step AS INTEGER) AS slot, AVG(dbm) AS average, MIN(dbm) AS low, MAX(dbm) AS high
       FROM signals WHERE dbm < 0 AND at >= :since GROUP BY slot ORDER BY slot`,
    )
    .all({ id: networkId, step: stepMinutes * 60, since }) as Row[];
  const latest = db().prepare(`${SIGNALS} SELECT at, dbm FROM signals WHERE dbm < 0 ORDER BY at DESC LIMIT 1`).get({ id: networkId }) as Row | undefined;
  const tests = db().prepare("SELECT * FROM speed_tests WHERE network_id = ? ORDER BY at DESC LIMIT 500").all(networkId) as Row[];
  const checks = db().prepare("SELECT * FROM connection_checks WHERE network_id = ? ORDER BY at DESC LIMIT 100").all(networkId) as Row[];
  return {
    weakSignals: weakSignals(networkId),
    checks: checks.map((r) => ({
      at: r.at as string,
      quiet: JSON.parse(r.quiet_json as string),
      busy: json(r.busy_json) ?? null,
      signalDbm: r.signal_dbm as number | null,
      line: json(r.line_json) ?? null,
    })),
    signal: points.map((r) => ({
      at: new Date((r.slot as number) * stepMinutes * 60_000).toISOString(),
      average: Math.round(r.average as number),
      low: r.low as number,
      high: r.high as number,
    })),
    stepMinutes,
    latestSignal: latest ? { at: latest.at as string, dbm: latest.dbm as number } : null,
    speedTests: tests.map((r) => ({
      at: r.at as string,
      downMbps: r.down_mbps as number,
      upMbps: r.up_mbps as number,
      idleMs: r.idle_ms as number | null,
      busyMs: r.busy_ms as number | null,
      bytesUsed: r.bytes_used as number | null,
      signalDbm: r.signal_dbm as number | null,
    })),
  };
}

// ------------------------------------------------------------------ settings

const DEFAULTS: Settings = { trustScope: "shared", wifiNames: false, signalMinutes: 1, usageMinutes: 60, routerDetails: true, notifications: true, menuBar: false };

function settings(): Settings {
  const out = { ...DEFAULTS };
  for (const r of db().prepare("SELECT key, value FROM settings").all() as Row[]) {
    if ((r.key as string) in out) (out as Record<string, unknown>)[r.key as string] = JSON.parse(r.value as string);
  }
  return out;
}

function saveSetting<K extends keyof Settings>(key: K, value: Settings[K]) {
  db().prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)").run(key, JSON.stringify(value));
}

/**
 * Moving to separate trust copies what's shared to every network, so nothing is lost. Moving back keeps, for each
 * device, whichever choice was made most recently.
 */
function setTrustScope(scope: TrustScope) {
  if (settings().trustScope === scope) return;
  tx(db(), () => {
    if (scope === "network") {
      db().exec(
        `UPDATE network_devices SET trusted = d.trusted, nickname = d.nickname, updated_at = d.updated_at
         FROM devices d WHERE d.mac = network_devices.mac`,
      );
    } else {
      db().exec(
        `UPDATE devices SET trusted = x.trusted, nickname = x.nickname, updated_at = x.updated_at
         FROM (SELECT mac, trusted, nickname, updated_at, ROW_NUMBER() OVER (PARTITION BY mac ORDER BY updated_at DESC) AS n
               FROM network_devices WHERE updated_at IS NOT NULL) x
         WHERE x.n = 1 AND x.mac = devices.mac AND (devices.updated_at IS NULL OR x.updated_at > devices.updated_at)`,
      );
    }
    saveSetting("trustScope", scope);
  });
}

export interface DevicePatch {
  trusted?: boolean;
  nickname?: string | null;
  /** You've looked at this new device, whether or not you trust it */
  reviewed?: true;
  /** Your own choice of type, or null to detect it */
  kind?: DeviceKind | null;
  note?: string | null;
}

// ------------------------------------------------------------------ public API

/** Everything below about scans means the network this Mac was last connected to, unless a network is named. */
export const store = {
  init() {
    getDb();
    importLegacyJson();
    adoptUnassignedScans();
    fillRouterNames();
  },
  get known() {
    return knownDevices(currentNetworkId());
  },
  /** Devices as they stand on the network a scan found, or on a network seen for the first time */
  knownOn(identity: NetworkIdentity) {
    return knownDevices(findNetwork(identity));
  },
  hasPriorScanOn(identity: NetworkIdentity) {
    const found = findNetwork(identity);
    return !!found && latestNetworkScanId(found) !== null;
  },
  get history() {
    return readHistory(currentNetworkId());
  },
  get lastScan() {
    return readLastScan(currentNetworkId());
  },
  get deepResults() {
    return readDeepResults(currentNetworkId());
  },
  get currentNetworkId() {
    return currentNetworkId();
  },
  setConnection(c: Connection | null) {
    connection = c;
  },
  /** Whether this Mac is on a saved network, one not scanned yet, or none */
  get connection(): ConnectionStatus {
    if (connection === undefined) return "checking";
    if (connection === null) return "offline";
    return findNetwork(connection) ? "known" : "new";
  },
  get networks() {
    return readNetworks();
  },
  view(networkId: string): NetworkView | null {
    if (!db().prepare("SELECT 1 FROM networks WHERE id = ?").get(networkId)) return null;
    return {
      lastScan: readLastScan(networkId),
      history: readHistory(networkId),
      deepResults: readDeepResults(networkId),
      privilegedResults: readPrivilegedResults(networkId),
      dhcp: dhcpStatus(networkId),
    };
  },
  health(networkId: string, hours: HealthHours): NetworkHealth | null {
    return db().prepare("SELECT 1 FROM networks WHERE id = ?").get(networkId) ? readHealth(networkId, hours) : null;
  },
  saveSignal(networkId: string, at: string, dbm: number) {
    db().prepare("INSERT OR REPLACE INTO signal_readings (network_id, at, signal_dbm) VALUES (?, ?, ?)").run(networkId, at, dbm);
    db().prepare("DELETE FROM signal_readings WHERE at < ?").run(new Date(Date.now() - KEEP_SIGNAL_DAYS * 86_400_000).toISOString());
  },
  /** Null if the network is gone, or no router on it has given a reading */
  usage(networkId: string, hours: HealthHours): UsageHistory | null {
    const rows = db().prepare("SELECT * FROM usage_readings WHERE network_id = ? ORDER BY at").all(networkId) as Row[];
    const readings = rows.map((r) => ({ at: r.at as string, router: r.router as string, startedAt: r.started_at as string | null, received: r.received as number, sent: r.sent as number }));
    return readings.length ? usageHistory(readings, { now: Date.now(), hours, everyMinutes: settings().usageMinutes }) : null;
  },
  hasUsage: (networkId: string) => !!db().prepare("SELECT 1 FROM usage_readings WHERE network_id = ? LIMIT 1").get(networkId),
  saveUsage(networkId: string, r: UsageReading) {
    db()
      .prepare("INSERT OR REPLACE INTO usage_readings (network_id, at, router, started_at, received, sent) VALUES (?, ?, ?, ?, ?, ?)")
      .run(networkId, r.at, r.router, r.startedAt, r.received, r.sent);
    db().prepare("DELETE FROM usage_readings WHERE at < ?").run(new Date(Date.now() - KEEP_USAGE_DAYS * 86_400_000).toISOString());
  },
  saveSpeedTest(networkId: string, t: SpeedTest) {
    db()
      .prepare("INSERT OR REPLACE INTO speed_tests (network_id, at, down_mbps, up_mbps, idle_ms, busy_ms, bytes_used, signal_dbm) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(networkId, t.at, t.downMbps, t.upMbps, t.idleMs, t.busyMs, t.bytesUsed, t.signalDbm);
  },
  saveConnectionCheck(networkId: string, c: ConnectionCheck) {
    db()
      .prepare("INSERT OR REPLACE INTO connection_checks (network_id, at, quiet_json, busy_json, signal_dbm, line_json) VALUES (?, ?, ?, ?, ?, ?)")
      .run(networkId, c.at, JSON.stringify(c.quiet), c.busy && JSON.stringify(c.busy), c.signalDbm, c.line && JSON.stringify(c.line));
  },
  renameNetwork(networkId: string, name: string | null) {
    return renameNetwork(networkId, name);
  },
  /** Deletes a network and everything scanned on it. Devices stay known from other networks. */
  forgetNetwork(networkId: string) {
    return tx(db(), () => {
      db().prepare("DELETE FROM scans WHERE network_id = ?").run(networkId);
      db().prepare("DELETE FROM dhcp_checks WHERE network_id = ?").run(networkId);
      db().prepare("DELETE FROM network_devices WHERE network_id = ?").run(networkId);
      db().prepare("DELETE FROM network_wifi_names WHERE network_id = ?").run(networkId);
      db().exec("DELETE FROM devices WHERE mac NOT IN (SELECT mac FROM network_devices)");
      return db().prepare("DELETE FROM networks WHERE id = ?").run(networkId).changes > 0;
    });
  },
  get settings() {
    return settings();
  },
  updateSettings(patch: Partial<Settings>) {
    if (patch.trustScope) setTrustScope(patch.trustScope);
    for (const key of ["wifiNames", "signalMinutes", "usageMinutes", "routerDetails", "notifications", "menuBar"] as const) if (patch[key] !== undefined) saveSetting(key, patch[key]);
  },
  setAutoScan(networkId: string, hours: AutoScanHours) {
    return db().prepare("UPDATE networks SET auto_scan_hours = ? WHERE id = ?").run(hours, networkId).changes > 0;
  },
  /** Stops a finding counting until its severity or the facts behind it change. False if it isn't there to accept. */
  acceptFinding(networkId: string, key: string, note: string | null) {
    const scan = readLastScan(networkId);
    const f = [...(scan?.findings ?? []), ...(scan?.acceptedFindings ?? [])].find((x) => x.id === key);
    if (!f) return false;
    db()
      .prepare("INSERT OR REPLACE INTO accepted_findings (network_id, finding_key, severity, basis, note, accepted_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(networkId, key, f.severity, basisOf(f), note?.trim() || null, new Date().toISOString());
    saveScore(networkId);
    return true;
  },
  unacceptFinding(networkId: string, key: string) {
    const found = db().prepare("DELETE FROM accepted_findings WHERE network_id = ? AND finding_key = ?").run(networkId, key).changes > 0;
    if (found) saveScore(networkId);
    return found;
  },
  timeline(networkId: string, mac: string) {
    return deviceTimeline(networkId, mac);
  },
  /** New findings in a network's latest scan that are worth a notification */
  news(networkId: string) {
    const scan = readLastScan(networkId);
    return scan ? newsIn(scan) : [];
  },
  /** Saves a scan against its network, saving the network first if it's new. */
  recordScan(result: NewScan, known: Record<string, KnownDevice>, identity: NetworkIdentity) {
    tx(db(), () => {
      const networkId = networkFor(identity, result.finishedAt);
      result.networkId = networkId;
      if (result.network.routerDetails) db().prepare("UPDATE networks SET router_model = ? WHERE id = ?").run(result.network.routerDetails.model, networkId);
      annotateFindings(result.findings, result.finishedAt, networkId);
      const hadScans = latestNetworkScanId(networkId) !== null;
      for (const k of Object.values(known)) upsertDevice(k);
      for (const d of result.devices) upsertNetworkDevice(networkId, { ...known[d.mac]!, firstSeen: d.firstSeen, lastSeen: d.lastSeen, trusted: d.trusted }, hadScans && d.isNew && !d.trusted && !d.isSelf);
      writeNetworkScan(result);
      prune();
      saveScore(networkId);
    });
  },
  saveDeepResult(r: DeepScanResult) {
    tx(db(), () => {
      const networkId = currentNetworkId();
      writeDeepScan(r, networkId);
      prune();
      saveScore(networkId);
    });
  },
  get privilegedRequests() {
    return readPrivilegedRequests();
  },
  get privilegedResults() {
    return readPrivilegedResults(currentNetworkId());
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
    return dhcpStatus(currentNetworkId());
  },
  get networkCheckRequest(): PrivilegedRequest | null {
    const r = db().prepare("SELECT * FROM privileged_requests WHERE mac = ?").get(NETWORK_CHECK_KEY) as Row | undefined;
    return r
      ? { mac: r.mac as string, ip: r.ip as string, command: r.command as string, outputPath: r.output_path as string, createdAt: r.created_at as string }
      : null;
  },
  saveDhcpCheck(c: DhcpCheck) {
    tx(db(), () => {
      const networkId = currentNetworkId();
      writeDhcpCheck(c, networkId);
      db().prepare("DELETE FROM privileged_requests WHERE mac = ?").run(NETWORK_CHECK_KEY);
      prune();
      saveScore(networkId);
    });
  },
  savePrivilegedResult(r: PrivilegedScanResult, dhcp?: DhcpCheck) {
    tx(db(), () => {
      const networkId = currentNetworkId();
      if (dhcp) writeDhcpCheck(dhcp, networkId);
      writePrivilegedScan(r, networkId);
      db().prepare("DELETE FROM privileged_requests WHERE mac = ?").run(r.mac);
      prune();
      saveScore(networkId);
    });
  },
  /**
   * Trust, nicknames and reviews apply everywhere, or only on the given network, depending on the setting. A device's
   * type and note describe the device itself, so they always apply everywhere.
   */
  updateDevice(mac: string, patch: DevicePatch, networkId = currentNetworkId()) {
    const separate = settings().trustScope === "network";
    const table = separate ? "network_devices" : "devices";
    const where = separate ? "mac = ? AND network_id = ?" : "mac = ?";
    const args = separate ? [mac, networkId] : [mac];
    if (!db().prepare(`SELECT 1 FROM ${table} WHERE ${where}`).get(...args)) return false;
    const now = new Date().toISOString();
    tx(db(), () => {
      if (patch.trusted !== undefined) db().prepare(`UPDATE ${table} SET trusted = ?, updated_at = ? WHERE ${where}`).run(patch.trusted ? 1 : 0, now, ...args);
      if (patch.nickname !== undefined)
        db().prepare(`UPDATE ${table} SET nickname = ?, updated_at = ? WHERE ${where}`).run(patch.nickname?.trim() || null, now, ...args);
      if (patch.reviewed || patch.trusted) db().prepare(`UPDATE network_devices SET review = 'done' WHERE ${where}`).run(...args);
      if (patch.kind !== undefined) db().prepare("UPDATE devices SET kind = ? WHERE mac = ?").run(patch.kind, mac);
      if (patch.note !== undefined) db().prepare("UPDATE devices SET note = ? WHERE mac = ?").run(patch.note?.trim() || null, mac);
      if (networkId) saveScore(networkId);
    });
    return true;
  },
};
