import fs from "node:fs";
import path from "node:path";
import { dataDir, tx } from "../db.ts";
import { upsertDevice } from "./devices.ts";
import { db } from "./sql.ts";
import { writeDeepScan, writeNetworkScan } from "./write-scans.ts";
import type { DeepScanResult, Finding, ScanHistoryEntry, ScanResult } from "../../shared/types.ts";
import type { Row } from "./sql.ts";
import type { KnownDevice } from "./types.ts";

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

export function importLegacyJson() {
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
