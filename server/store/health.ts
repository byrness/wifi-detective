import { db, json } from "./sql.ts";
import type { DeviceLink, HealthHours, NetworkHealth, WifiBand } from "../../shared/types.ts";
import type { Row } from "./sql.ts";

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

export function readHealth(networkId: string, hours: HealthHours): NetworkHealth {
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
  const rooms = db().prepare("SELECT * FROM room_checks WHERE network_id = ? ORDER BY at DESC").all(networkId) as Row[];
  return {
    weakSignals: weakSignals(networkId),
    rooms: rooms.map((r) => ({
      at: r.at as string,
      room: r.room as string,
      signalDbm: r.signal_dbm as number,
      lowestDbm: r.lowest_dbm as number,
      noiseDbm: r.noise_dbm as number | null,
      band: r.band as WifiBand | null,
      quiet: JSON.parse(r.quiet_json as string),
      speed: r.down_mbps === null ? null : { downMbps: r.down_mbps as number, upMbps: r.up_mbps as number },
    })),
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
