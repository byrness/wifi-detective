import { tx } from "../db.ts";
import { db } from "./sql.ts";
import type { Settings, TrustScope } from "../../shared/types.ts";
import type { Row } from "./sql.ts";

const DEFAULTS: Settings = { trustScope: "shared", wifiNames: false, signalMinutes: 1, usageMinutes: 60, deviceSeconds: 30, routerDetails: true, notifications: true, menuBar: false, updateChecks: true, logMegabytes: 10 };

export function settings(): Settings {
  const out = { ...DEFAULTS };
  for (const r of db().prepare("SELECT key, value FROM settings").all() as Row[]) {
    if ((r.key as string) in out) (out as Record<string, unknown>)[r.key as string] = JSON.parse(r.value as string);
  }
  return out;
}

export function saveSetting<K extends keyof Settings>(key: K, value: Settings[K]) {
  db().prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)").run(key, JSON.stringify(value));
}

/**
 * Moving to separate trust copies what's shared to every network, so nothing is lost. Moving back keeps, for each
 * device, whichever choice was made most recently.
 */
export function setTrustScope(scope: TrustScope) {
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
