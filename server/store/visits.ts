import { DEFAULT_PRESENCE_MINUTES, type PresenceMinutes, type Visit } from "../../shared/types.ts";
import { db, str } from "./sql.ts";
import type { Row } from "./sql.ts";

const MINUTE = 60_000;
/** A device has to miss this many checks in a row to count as gone, however long that takes */
const MISSES = 3;
const KEEP_SHOWN = 30;

/** What a quick check found, by MAC address */
export interface PresenceCheck {
  /** When it started */
  at: number;
  /** Devices that answered, and when they last did */
  heard: Map<string, number>;
  /** Devices that can't be told either way: they never answer pings, and macOS hasn't asked them again yet */
  unsure: Set<string>;
}

/** A device coming or going */
export interface Movement {
  type: "joined" | "left";
  mac: string;
  startedAt: string;
  /** For a join, false when it came while nothing was checking, so the time isn't known */
  sawArrival: boolean;
  lastAt: string;
  /** When it was last here before this visit, if it ever was */
  before: string | null;
}

const ms = (v: unknown) => (v ? Date.parse(v as string) : 0);
const iso = (t: number) => new Date(t).toISOString();

export function presenceCheckedAt(networkId: string): number {
  return ms((db().prepare("SELECT presence_checked_at FROM networks WHERE id = ?").get(networkId) as Row | undefined)?.presence_checked_at);
}

/** Checks that start again after being off can't say who came or went in between, so they start afresh. */
export function setPresenceMinutes(networkId: string, minutes: PresenceMinutes) {
  const before = (db().prepare("SELECT presence_minutes FROM networks WHERE id = ?").get(networkId) as Row | undefined)?.presence_minutes;
  if (!minutes !== !before) {
    db().prepare("UPDATE visits SET ended = 'unknown' WHERE network_id = ? AND ended IS NULL").run(networkId);
    db().prepare("UPDATE networks SET presence_started_at = NULL, presence_since = NULL, presence_checked_at = NULL WHERE id = ?").run(networkId);
  }
  db().prepare("UPDATE networks SET presence_minutes = ? WHERE id = ?").run(minutes, networkId);
}

/** Turns checks on if they're off. */
export function startPresence(networkId: string) {
  const n = db().prepare("SELECT presence_minutes FROM networks WHERE id = ?").get(networkId) as Row | undefined;
  if (n && !n.presence_minutes) setPresenceMinutes(networkId, DEFAULT_PRESENCE_MINUTES);
}

/**
 * Works out who came and went from one quick check. A device leaves once it has been silent for long enough, and only
 * joins again after that, so a phone that naps doesn't keep coming and going.
 *
 * Nothing is guessed about a gap in the checks, such as while the Mac slept. A device that's there on both sides of one
 * gets a new visit without having "joined", and one that's gone afterwards has an end that isn't known.
 */
export function recordPresence(networkId: string, { at, heard, unsure }: PresenceCheck): Movement[] {
  const n = db().prepare("SELECT * FROM networks WHERE id = ?").get(networkId) as Row;
  const gone = (n.presence_gone_minutes as number) * MINUTE;
  const checked = ms(n.presence_checked_at);
  const gap = !checked || at - checked >= gone;
  const since = gap ? at : ms(n.presence_since);
  const started = ms(n.presence_started_at) || at;
  // Just after checks are turned on, a device not seen yet was probably napping
  const settling = at - started < gone;

  const movements: Movement[] = [];
  const open = new Map((db().prepare("SELECT * FROM visits WHERE network_id = ? AND ended IS NULL").all(networkId) as Row[]).map((r) => [r.mac as string, r]));
  const end = db().prepare("UPDATE visits SET ended = ?, misses = 0 WHERE network_id = ? AND mac = ? AND started_at = ?");
  const lastHere = db().prepare(
    `SELECT MAX(at) AS at FROM (SELECT last_at AS at FROM visits WHERE network_id = :id AND mac = :mac
                                UNION ALL SELECT last_seen FROM network_devices WHERE network_id = :id AND mac = :mac)`,
  );
  const begin = db().prepare("INSERT INTO visits (network_id, mac, started_at, saw_arrival, last_at) VALUES (?, ?, ?, ?, ?)");

  for (const [mac, v] of open) {
    if (heard.has(mac)) {
      if (ms(v.last_at) >= since) {
        db().prepare("UPDATE visits SET last_at = ?, misses = 0 WHERE network_id = ? AND mac = ? AND started_at = ?").run(iso(Math.max(ms(v.last_at), heard.get(mac)!)), networkId, mac, v.started_at);
        continue;
      }
      end.run("unknown", networkId, mac, v.started_at);
      const now = iso(Math.max(since, heard.get(mac)!));
      begin.run(networkId, mac, now, 0, now);
    } else if (!unsure.has(mac)) {
      const misses = (v.misses as number) + 1;
      const fromBefore = ms(v.last_at) < since;
      if (misses >= MISSES && at - Math.max(ms(v.last_at), since) >= gone) {
        end.run(fromBefore ? "unknown" : "left", networkId, mac, v.started_at);
        if (!fromBefore) movements.push({ type: "left", mac, startedAt: v.started_at as string, sawArrival: !!v.saw_arrival, lastAt: v.last_at as string, before: null });
      } else db().prepare("UPDATE visits SET misses = ? WHERE network_id = ? AND mac = ? AND started_at = ?").run(misses, networkId, mac, v.started_at);
    }
  }

  for (const [mac, heardAt] of heard) {
    if (open.has(mac)) continue;
    const before = str((lastHere.get({ id: networkId, mac }) as Row).at);
    const now = iso(Math.max(since, heardAt));
    const sawArrival = !gap && !settling;
    begin.run(networkId, mac, now, sawArrival ? 1 : 0, now);
    if (!settling) movements.push({ type: "joined", mac, startedAt: now, sawArrival, lastAt: now, before });
  }

  db().prepare("UPDATE networks SET presence_started_at = ?, presence_since = ?, presence_checked_at = ? WHERE id = ?").run(iso(started), iso(since), iso(at), networkId);
  return movements;
}

/** A device's latest visits, newest first. */
export function readVisits(networkId: string, mac: string): Visit[] {
  const rows = db().prepare("SELECT * FROM visits WHERE network_id = ? AND mac = ? ORDER BY started_at DESC LIMIT ?").all(networkId, mac, KEEP_SHOWN) as Row[];
  return rows.map((r) => ({ startedAt: r.started_at as string, sawArrival: !!r.saw_arrival, lastAt: r.last_at as string, state: (r.ended as "left" | "unknown" | null) ?? "here" }));
}
