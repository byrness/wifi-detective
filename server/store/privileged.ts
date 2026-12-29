import { NETWORK_CHECK_KEY } from "../scanner/privileged.ts";
import { knownDevices } from "./devices.ts";
import { deviceFindings, rowToPort } from "./read-scans.ts";
import { db, str } from "./sql.ts";
import { insertFindings, insertServices } from "./write-scans.ts";
import type { PrivilegedRequest, PrivilegedScanResult } from "../../shared/types.ts";
import type { Row } from "./sql.ts";

export function writePrivilegedScan(r: PrivilegedScanResult, networkId: string | null) {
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

export function readPrivilegedResults(networkId: string | null): Record<string, PrivilegedScanResult> {
  const rows = db()
    .prepare(
      `SELECT * FROM scans s WHERE kind = 'privileged' AND network_id IS ?
         AND finished_at = (SELECT MAX(finished_at) FROM scans WHERE kind = 'privileged' AND target_mac = s.target_mac AND network_id IS s.network_id)`,
    )
    .all(networkId) as Row[];
  const known = knownDevices(networkId);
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
      findings: deviceFindings(scanId, d.ip, known[mac]),
    };
  }
  return out;
}

export function readPrivilegedRequests(networkId: string | null): Record<string, PrivilegedRequest> {
  const out: Record<string, PrivilegedRequest> = {};
  for (const r of db().prepare("SELECT * FROM privileged_requests WHERE mac != ? AND network_id IS ?").all(NETWORK_CHECK_KEY, networkId) as Row[]) {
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
