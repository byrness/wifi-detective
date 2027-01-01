import { usageHistory } from "../shared/usage.ts";
import { eraseDeleted, getDb, tx } from "./db.ts";
import { deleteResultFiles, NETWORK_CHECK_KEY } from "./scanner/privileged.ts";
import { answerPings, knownDevices, upsertDevice, upsertNetworkDevice } from "./store/devices.ts";
import { dhcpStatus, writeDhcpCheck } from "./store/dhcp.ts";
import { readHealth } from "./store/health.ts";
import { importLegacyJson } from "./store/legacy.ts";
import { adoptUnassignedScans, currentNetworkId, fillRouterNames, findNetwork, getConnection, networkFor, readNetworks, renameNetwork, setConnection } from "./store/networks.ts";
import { readPrivilegedRequests, readPrivilegedResults, writePrivilegedScan } from "./store/privileged.ts";
import { basisOf, deviceTimeline, newsIn, readDeepResults, readHistory, readLastScan, saveScore } from "./store/read-scans.ts";
import { saveSetting, setTrustScope, settings } from "./store/settings.ts";
import { db } from "./store/sql.ts";
import { presenceCheckedAt, recordPresence, setPresenceMinutes, startPresence, type Movement, type PresenceCheck } from "./store/visits.ts";
import { annotateFindings, latestNetworkScanId, prune, writeDeepScan, writeNetworkScan } from "./store/write-scans.ts";
import type { AutoScanHours, ConnectionCheck, ConnectionStatus, DeepScanResult, DeviceKind, DhcpCheck, DhcpStatus, HealthHours, NetworkHealth, NetworkView, NewScan, PresenceNotify, PresenceSettings, PrivilegedRequest, PrivilegedScanResult, RoomCheck, Settings, SpeedTest, UsageHistory, UsageReading } from "../shared/types.ts";
import type { Row } from "./store/sql.ts";
import type { OnNetwork, Stayed } from "./store/on-network.ts";
import type { KnownDevice, NetworkIdentity } from "./store/types.ts";

export { routerName } from "./store/networks.ts";
export type { KnownDevice, NetworkIdentity } from "./store/types.ts";
export type { Movement } from "./store/visits.ts";

const KEEP_USAGE_DAYS = 32; // the longest chart, and the part day before it
const KEEP_SIGNAL_DAYS = 30; // readings can be taken every minute, so they're kept for less time than scans

const KEEP_ROOM_CHECKS = 10; // for each room, to compare with after moving something

export interface DevicePatch {
  trusted?: boolean;
  nickname?: string | null;
  /** You've looked at this new device, whether or not you trust it */
  reviewed?: true;
  /** Your own choice of type, or null to detect it */
  kind?: DeviceKind | null;
  note?: string | null;
  /** Alerts for this device on one network, or null to follow the network's setting */
  notify?: PresenceNotify | null;
}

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
  /** Devices that usually answer pings, on any network */
  answerPings,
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
  setConnection,
  /** Whether this Mac is on a saved network, one not scanned yet, or none */
  get connection(): ConnectionStatus {
    const connection = getConnection();
    if (connection === undefined) return "checking";
    if (connection === null) return "offline";
    if (connection.vpn) return "vpn";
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
  saveSignal({ id: networkId }: OnNetwork, at: string, dbm: number) {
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
  saveUsage({ id: networkId }: OnNetwork, r: UsageReading) {
    db()
      .prepare("INSERT OR REPLACE INTO usage_readings (network_id, at, router, started_at, received, sent) VALUES (?, ?, ?, ?, ?, ?)")
      .run(networkId, r.at, r.router, r.startedAt, r.received, r.sent);
    db().prepare("DELETE FROM usage_readings WHERE at < ?").run(new Date(Date.now() - KEEP_USAGE_DAYS * 86_400_000).toISOString());
  },
  saveSpeedTest({ id: networkId }: OnNetwork, t: SpeedTest) {
    db()
      .prepare("INSERT OR REPLACE INTO speed_tests (network_id, at, down_mbps, up_mbps, idle_ms, busy_ms, bytes_used, signal_dbm) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(networkId, t.at, t.downMbps, t.upMbps, t.idleMs, t.busyMs, t.bytesUsed, t.signalDbm);
  },
  saveConnectionCheck({ id: networkId }: OnNetwork, c: ConnectionCheck) {
    db()
      .prepare("INSERT OR REPLACE INTO connection_checks (network_id, at, quiet_json, busy_json, signal_dbm, line_json) VALUES (?, ?, ?, ?, ?, ?)")
      .run(networkId, c.at, JSON.stringify(c.quiet), c.busy && JSON.stringify(c.busy), c.signalDbm, c.line && JSON.stringify(c.line));
  },
  saveRoomCheck({ id: networkId }: OnNetwork, c: RoomCheck) {
    db()
      .prepare("INSERT OR REPLACE INTO room_checks (network_id, at, room, signal_dbm, lowest_dbm, noise_dbm, band, quiet_json, down_mbps, up_mbps) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(networkId, c.at, c.room, c.signalDbm, c.lowestDbm, c.noiseDbm, c.band, JSON.stringify(c.quiet), c.speed?.downMbps ?? null, c.speed?.upMbps ?? null);
    db()
      .prepare(
        `DELETE FROM room_checks WHERE network_id = :id AND room = :room
           AND at NOT IN (SELECT at FROM room_checks WHERE network_id = :id AND room = :room ORDER BY at DESC LIMIT ${KEEP_ROOM_CHECKS})`,
      )
      .run({ id: networkId, room: c.room });
  },
  /** Deletes a room's checks. False if there were none */
  deleteRoom: (networkId: string, room: string) => db().prepare("DELETE FROM room_checks WHERE network_id = ? AND room = ?").run(networkId, room).changes > 0,
  renameNetwork(networkId: string, name: string | null) {
    return renameNetwork(networkId, name);
  },
  /** Deletes a network and everything scanned on it. Devices stay known from other networks. Follow it with eraseDeleted. */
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
  /** Clears what was deleted from every file that may still hold it: nmap's results, the database's free space and backups. */
  eraseDeleted() {
    deleteResultFiles((db().prepare("SELECT output_path FROM privileged_requests").all() as Row[]).map((r) => r.output_path as string));
    eraseDeleted();
  },
  get settings() {
    return settings();
  },
  updateSettings(patch: Partial<Settings>) {
    if (patch.trustScope) setTrustScope(patch.trustScope);
    for (const key of ["wifiNames", "signalMinutes", "usageMinutes", "deviceSeconds", "routerDetails", "notifications", "menuBar", "updateChecks", "logMegabytes"] as const) if (patch[key] !== undefined) saveSetting(key, patch[key]);
  },
  setAutoScan(networkId: string, hours: AutoScanHours) {
    return db().prepare("UPDATE networks SET auto_scan_hours = ? WHERE id = ?").run(hours, networkId).changes > 0;
  },
  /** Alerts are no use without checks, so turning one on turns those on too, unless the same change turns them off. */
  setPresence(networkId: string, patch: Partial<PresenceSettings>) {
    tx(db(), () => {
      if (patch.notify !== undefined) db().prepare("UPDATE networks SET presence_notify = ? WHERE id = ?").run(patch.notify, networkId);
      if (patch.goneMinutes !== undefined) db().prepare("UPDATE networks SET presence_gone_minutes = ? WHERE id = ?").run(patch.goneMinutes, networkId);
      if (patch.minutes !== undefined) setPresenceMinutes(networkId, patch.minutes);
      else if (patch.notify && patch.notify !== "off") startPresence(networkId);
    });
  },
  /** Notes which devices a quick check found, and returns who came and went */
  savePresence: ({ id: networkId }: OnNetwork, check: PresenceCheck): Movement[] => tx(db(), () => recordPresence(networkId, check)),
  /** When the latest quick check of a network was, in milliseconds. 0 if there hasn't been one since it was turned on */
  presenceCheckedAt: (networkId: string) => presenceCheckedAt(networkId),
  /** Remembers that a notification said these devices joined, so a scan doesn't say it again */
  markAnnounced(networkId: string, joined: Movement[]) {
    for (const m of joined) db().prepare("UPDATE visits SET announced = 1 WHERE network_id = ? AND mac = ? AND started_at = ?").run(networkId, m.mac, m.startedAt);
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
  recordScan(_stayed: Stayed, result: NewScan, known: Record<string, KnownDevice>, identity: NetworkIdentity) {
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
  saveDeepResult({ id: networkId }: OnNetwork, r: DeepScanResult) {
    tx(db(), () => {
      writeDeepScan(r, networkId);
      prune();
      saveScore(networkId);
    });
  },
  /** Commands waiting for a result, made for the network this Mac is on */
  get privilegedRequests() {
    return readPrivilegedRequests(currentNetworkId());
  },
  /** Whether there were any */
  cancelRequestsFromOtherNetworks() {
    return db().prepare("DELETE FROM privileged_requests WHERE network_id IS NOT ?").run(currentNetworkId()).changes > 0;
  },
  get privilegedResults() {
    return readPrivilegedResults(currentNetworkId());
  },
  savePrivilegedRequest({ id: networkId }: OnNetwork, r: PrivilegedRequest) {
    db()
      .prepare("INSERT OR REPLACE INTO privileged_requests (mac, ip, command, output_path, created_at, network_id) VALUES (?, ?, ?, ?, ?, ?)")
      .run(r.mac, r.ip, r.command, r.outputPath, r.createdAt, networkId);
  },
  deletePrivilegedRequest(mac: string) {
    db().prepare("DELETE FROM privileged_requests WHERE mac = ?").run(mac);
  },
  get dhcp(): DhcpStatus {
    return dhcpStatus(currentNetworkId());
  },
  get networkCheckRequest(): PrivilegedRequest | null {
    const r = db().prepare("SELECT * FROM privileged_requests WHERE mac = ? AND network_id IS ?").get(NETWORK_CHECK_KEY, currentNetworkId()) as Row | undefined;
    return r
      ? { mac: r.mac as string, ip: r.ip as string, command: r.command as string, outputPath: r.output_path as string, createdAt: r.created_at as string }
      : null;
  },
  saveDhcpCheck({ id: networkId }: OnNetwork, c: DhcpCheck) {
    tx(db(), () => {
      writeDhcpCheck(c, networkId);
      db().prepare("DELETE FROM privileged_requests WHERE mac = ?").run(NETWORK_CHECK_KEY);
      prune();
      saveScore(networkId);
    });
  },
  savePrivilegedResult({ id: networkId }: OnNetwork, r: PrivilegedScanResult, dhcp?: DhcpCheck) {
    tx(db(), () => {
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
      if (patch.notify !== undefined && networkId) {
        const set = db().prepare("UPDATE network_devices SET notify = ? WHERE network_id = ? AND mac = ?").run(patch.notify, networkId, mac);
        if (set.changes && patch.notify && patch.notify !== "off") startPresence(networkId);
      }
      if (networkId) saveScore(networkId);
    });
    return true;
  },
};
