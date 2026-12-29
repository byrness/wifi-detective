import { db } from "./sql.ts";
import type { DeepScanResult, Finding, NewScan, OpenPort, ScanHistoryEntry } from "../../shared/types.ts";
import type { Row } from "./sql.ts";

const KEEP_SCANS = 100; // always keep at least this many network scans…
const KEEP_DAYS = 90; // …and everything newer than this

export function insertServices(scanId: string, mac: string, ports: OpenPort[]) {
  const stmt = db().prepare(
    `INSERT OR REPLACE INTO services (scan_id, mac, proto, port, service, banner, product, version, extrainfo, cpe, source, ipv6)
     VALUES (?, ?, 'tcp', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const p of ports) {
    stmt.run(scanId, mac, p.port, p.service, p.banner ?? null, p.product ?? null, p.version ?? null, p.extrainfo ?? null, p.cpe ?? null, p.source ?? "builtin", p.ipv6 ?? null);
  }
}

export function insertFindings(scanId: string, findings: Finding[], now: string) {
  const stmt = db().prepare(
    `INSERT OR REPLACE INTO findings (scan_id, finding_key, severity, category, mac, title, detail, recommendation, first_seen_at, basis, subject)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const f of findings) {
    stmt.run(scanId, f.id, f.severity, f.category, f.deviceMac ?? null, f.title, f.detail, f.recommendation, f.firstSeenAt ?? now, f.basis ?? null, f.subject ?? null);
  }
}

export function latestNetworkScanId(networkId: string | null): string | null {
  const r = db()
    .prepare("SELECT id FROM scans WHERE kind = 'network' AND network_id IS ? ORDER BY finished_at DESC LIMIT 1")
    .get(networkId) as Row | undefined;
  return r ? (r.id as string) : null;
}

/** Mark each finding new or carry forward when it was first seen (only across consecutive scans of the same network). */
export function annotateFindings(findings: Finding[], now: string, networkId: string) {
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
export function prune() {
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
  db().prepare("DELETE FROM visits WHERE ended IS NOT NULL AND last_at < ?").run(cutoff);
}

export function writeNetworkScan(result: NewScan, summary?: ScanHistoryEntry) {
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
       ttl, os_guess, netbios_name, snmp, upnp_json, mdns_json, ipv6_json, link_json, quiet, onvif_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
      d.mayBeOffline ? 1 : 0,
      d.onvif ? JSON.stringify(d.onvif) : null,
    );
    insertServices(result.id, d.mac, d.openPorts);
  }
  insertFindings(result.id, result.findings, result.finishedAt);
}

export function writeDeepScan(r: DeepScanResult, networkId: string | null) {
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
