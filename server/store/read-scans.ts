import { deviceRiskScore, newDeviceFinding, scoreFindings } from "../scanner/analyze.ts";
import { lookupVendor } from "../scanner/discovery.ts";
import { isStaleDeviceScan, stillStands } from "../scanner/merge.ts";
import { dhcpFindings } from "../scanner/privileged.ts";
import { knownDevices } from "./devices.ts";
import { dhcpChecks, isStale } from "./dhcp.ts";
import { db, json, str } from "./sql.ts";
import { readVisits } from "./visits.ts";
import { nameInText } from "../../shared/names.ts";
import type { DeepScanResult, Device, DeviceKind, DeviceTimeline, Finding, NetworkInfo, NmapService, OpenPort, ScanHistoryEntry, ScanResult, Severity } from "../../shared/types.ts";
import type { Row } from "./sql.ts";
import type { KnownDevice } from "./types.ts";

export function rowToPort(r: Row): OpenPort {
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

export function findingsFor(scanId: string): Finding[] {
  return (db().prepare("SELECT * FROM findings WHERE scan_id = ?").all(scanId) as Row[]).map(rowToFinding);
}

const SEVERITY_ORDER: Severity[] = ["critical", "high", "medium", "low", "info"];
const bySeverity = (a: Finding, b: Finding) => SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity);

/** The findings of one scan of a device, with its current name even if the latest network scan didn't list it. */
export function deviceFindings(scanId: string, ip: string, k: KnownDevice | undefined): Finding[] {
  const findings = findingsFor(scanId).sort(bySeverity);
  const name = k && nameInText({ nickname: k.nickname, hostname: k.hostname ?? null, upnp: { friendlyName: k.upnpName ?? undefined }, vendor: lookupVendor(k.mac), ip });
  for (const f of findings) rename(f, name);
  return findings;
}

/** Puts a device's current name in a finding's title. The last match is the name, since titles say what's wrong first. */
function rename(f: Finding, name: string | undefined) {
  if (!name || !f.subject || f.subject === name) return;
  const at = f.title.lastIndexOf(f.subject);
  if (at < 0) return;
  f.title = f.title.slice(0, at) + name + f.title.slice(at + f.subject.length);
  f.subject = name;
}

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
    onvif: json(o.onvif_json),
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
    notify: k?.notify ?? null,
    isNew: !trusted && k?.review === "needed", // only set for devices that joined after the first scan
    riskScore: deviceRiskScore(mac, findings),
  };
}

/** Looks up devices as they were in the last scan they answered, or the last that listed them if they never have. */
function lastFound(networkId: string | null): (k: KnownDevice) => Device | null {
  const last = db().prepare(
    `SELECT o.*, s.finished_at FROM observations o JOIN scans s ON s.id = o.scan_id
     WHERE o.mac = ? AND s.network_id IS ? ORDER BY o.quiet, s.finished_at DESC LIMIT 1`,
  );
  return (k) => {
    const o = last.get(k.mac, networkId) as Row | undefined;
    return o ? rowToDevice(o, o.quiet ? k.lastSeen : (o.finished_at as string), k, servicesFor(o.scan_id as string).get(k.mac) ?? [], []) : null;
  };
}

/** Devices this network has seen before that aren't in the given list, as they were when last seen. */
function offlineDevices(networkId: string | null, known: Record<string, KnownDevice>, present: Set<string>): Device[] {
  const find = lastFound(networkId);
  const out: Device[] = [];
  for (const k of Object.values(known)) {
    if (!k.seenHere || present.has(k.mac)) continue;
    const d = find(k);
    if (d) out.push({ ...d, isNew: k.review === "needed" && !k.trusted, isSelf: false, isGateway: false, offline: true });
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

export const basisOf = (f: Finding) => f.basis ?? null;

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

export function readLastScan(networkId: string | null): ScanResult | null {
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
  const find = lastFound(networkId);
  const devices = (db().prepare("SELECT * FROM observations WHERE scan_id = ?").all(scanId) as Row[]).map((o) => {
    const k = known[o.mac as string];
    const d = rowToDevice(o, finishedAt, k, services.get(o.mac as string) ?? [], []);
    // It was listed but didn't answer, so show what's known from when it did, apart from how well it was connected
    const found = o.quiet && k ? find(k) : null;
    return found ? { ...found, ip: d.ip, isNew: d.isNew, link: undefined, mayBeOffline: true } : d;
  });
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

  // Findings keep the name a device had when they were saved. Say what it's called now, above all if you've named it since
  const names = new Map([...devices, ...offline].map((d) => [d.mac, nameInText(d)]));
  for (const f of [...current, ...prevFindings]) rename(f, f.deviceMac && names.get(f.deviceMac));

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
export function saveScore(networkId: string | null) {
  const scan = readLastScan(networkId);
  if (scan) db().prepare("UPDATE scans SET score = ? WHERE id = ?").run(scan.score, scan.id);
}

/**
 * What's worth interrupting someone for after a scan: new findings of medium severity or worse. Leaves out any that
 * this network has had in the last 30 days, so a device that sleeps doesn't raise the same alarm each time it wakes.
 */
export function newsIn(scan: ScanResult): Finding[] {
  const since = new Date(Date.parse(scan.finishedAt) - 30 * 86_400_000).toISOString();
  const before = db().prepare(
    `SELECT 1 FROM findings f JOIN scans s ON s.id = f.scan_id
     WHERE f.finding_key = ? AND s.network_id = ? AND s.id != ? AND s.finished_at >= ? LIMIT 1`,
  );
  // A quick check may have announced a new device before the scan found it
  const announced = db().prepare("SELECT 1 FROM visits WHERE network_id = ? AND mac = ? AND announced AND last_at >= ? LIMIT 1");
  const told = (f: Finding) => f.id.startsWith("device-new:") && !!announced.get(scan.networkId, f.deviceMac!, since);
  return scan.findings.filter((f) => f.isNew && ["critical", "high", "medium"].includes(f.severity) && !before.get(f.id, scan.networkId, scan.id, since) && !told(f));
}

const DAY = 86_400_000;

export function deviceTimeline(networkId: string, mac: string): DeviceTimeline | null {
  const rows = db()
    .prepare(
      `SELECT s.id, s.finished_at, o.ip, o.is_new FROM scans s LEFT JOIN observations o ON o.scan_id = s.id AND o.mac = ? AND NOT o.quiet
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
  return { scans: rows.slice(start).map((r) => ({ at: r.finished_at as string, seen: r.ip !== null })), events: events.reverse().slice(0, 50), visits: readVisits(networkId, mac) };
}

export function readHistory(networkId: string | null): ScanHistoryEntry[] {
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

export function readDeepResults(networkId: string | null): Record<string, DeepScanResult> {
  const rows = db()
    .prepare(
      `SELECT * FROM scans s WHERE kind = 'deep' AND network_id IS ?
         AND finished_at = (SELECT MAX(finished_at) FROM scans WHERE kind = 'deep' AND target_mac = s.target_mac AND network_id IS s.network_id)`,
    )
    .all(networkId) as Row[];
  const known = knownDevices(networkId);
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
      findings: deviceFindings(scanId, d.ip, known[mac]),
      nmap: d.nmap ? { ...d.nmap, note: d.nmap.note ?? undefined, services: nmapServices } : undefined,
    };
  }
  return out;
}
