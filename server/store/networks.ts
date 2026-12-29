import { randomUUID } from "node:crypto";
import { tx } from "../db.ts";
import { db, json, str } from "./sql.ts";
import type { AutoScanHours, NetworkSummary, PresenceSettings } from "../../shared/types.ts";
import type { Row } from "./sql.ts";
import type { NetworkIdentity } from "./types.ts";

type Connection = Pick<NetworkIdentity, "routerMac" | "cidr"> & { vpn?: true };
/** The network this Mac is on: null when it's on none, undefined until the server has looked */
let connection: Connection | null | undefined;
export const getConnection = () => connection;
export function setConnection(c: Connection | null) {
  connection = c;
}

/**
 * The saved network this Mac is on now, or null if it's on a network that hasn't been scanned, behind a VPN, or on none. Until the
 * server has looked, the network of the latest scan.
 */
export function currentNetworkId(): string | null {
  if (connection === null || connection?.vpn) return null;
  if (connection) return findNetwork(connection);
  const r = db().prepare("SELECT network_id FROM scans WHERE kind = 'network' ORDER BY finished_at DESC LIMIT 1").get() as Row | undefined;
  return r ? str(r.network_id) : null;
}

export function readNetworks(): NetworkSummary[] {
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
    presence: { minutes: r.presence_minutes, notify: r.presence_notify, goneMinutes: r.presence_gone_minutes } as PresenceSettings,
  }));
}

/** The saved network on this router and address range, if any. Wi-Fi names play no part, so a router's bands stay together. */
export function findNetwork(id: Pick<NetworkIdentity, "routerMac" | "cidr">): string | null {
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
export function networkFor(id: NetworkIdentity, now: string): string {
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
export function renameNetwork(networkId: string, name: string | null): boolean {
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
export function adoptUnassignedScans() {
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
export function fillRouterNames() {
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
