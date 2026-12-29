import { settings } from "./settings.ts";
import { db, str } from "./sql.ts";
import type { DeviceKind, PresenceNotify } from "../../shared/types.ts";
import type { Row } from "./sql.ts";
import type { KnownDevice } from "./types.ts";

/**
 * Every device ever seen, as it stands on one network: when it was first seen there, and the trust and nickname that
 * apply there. Names a device announces are remembered across networks.
 */
export function knownDevices(networkId: string | null): Record<string, KnownDevice> {
  const separate = settings().trustScope === "network";
  const rows = db()
    .prepare(
      `SELECT d.mac, d.last_ip, d.hostname, d.upnp_name, d.first_seen AS any_first_seen, d.last_seen AS any_last_seen,
              d.trusted AS shared_trusted, d.nickname AS shared_nickname, d.kind, d.note,
              n.first_seen, n.last_seen, n.trusted, n.nickname, n.review, n.notify, n.mac IS NOT NULL AS seen_here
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
      notify: (r.notify as PresenceNotify | null) ?? null,
    };
  }
  return out;
}

/** Devices that answered pings in most of their last few scans, so it means something when they don't. */
export function answerPings(): Set<string> {
  const rows = db()
    .prepare(
      `SELECT mac FROM
         (SELECT o.mac, o.ttl, ROW_NUMBER() OVER (PARTITION BY o.mac ORDER BY s.finished_at DESC) AS n
          FROM observations o JOIN scans s ON s.id = o.scan_id WHERE NOT o.quiet)
       WHERE n <= 10 GROUP BY mac HAVING COUNT(ttl) * 2 > COUNT(*)`,
    )
    .all() as Row[];
  return new Set(rows.map((r) => r.mac as string));
}

/** A device's record on one network. A device new to the network starts with the trust and nickname it has elsewhere. */
export function upsertNetworkDevice(networkId: string, k: KnownDevice, needsReview: boolean) {
  db()
    .prepare(
      `INSERT INTO network_devices (network_id, mac, first_seen, last_seen, trusted, nickname, updated_at, review)
       SELECT ?, ?, ?, ?, COALESCE(d.trusted, ?), d.nickname, d.updated_at, ? FROM (SELECT 1) LEFT JOIN devices d ON d.mac = ?
       ON CONFLICT (network_id, mac) DO UPDATE SET last_seen = excluded.last_seen`,
    )
    .run(networkId, k.mac, k.firstSeen, k.lastSeen, k.trusted ? 1 : 0, needsReview ? "needed" : null, k.mac);
}

export function upsertDevice(k: KnownDevice) {
  db()
    .prepare(
      `INSERT INTO devices (mac, first_seen, last_seen, last_ip, trusted, nickname, hostname, upnp_name)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (mac) DO UPDATE SET
         last_seen = MAX(devices.last_seen, excluded.last_seen), last_ip = excluded.last_ip,
         hostname = COALESCE(excluded.hostname, devices.hostname),
         upnp_name = COALESCE(excluded.upnp_name, devices.upnp_name)`,
    )
    .run(k.mac, k.firstSeen, k.lastSeen, k.lastIp, k.trusted ? 1 : 0, k.nickname, k.hostname ?? null, k.upnpName ?? null);
}
