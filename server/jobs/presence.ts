import { holdNetwork, whileOn } from "../current-network.ts";
import { busy, live, publishState } from "../live.ts";
import { LocalNetworkBlockedError } from "../scanner/access.ts";
import { lookupVendor } from "../scanner/discovery.ts";
import { localNetwork } from "../scanner/network.ts";
import { lookAround } from "../scanner/presence.ts";
import { isRandomizedMac } from "../scanner/util.ts";
import { describeMovements, presenceDue, type NamedMovement } from "../schedule.ts";
import { store, type KnownDevice, type Movement } from "../store.ts";
import { deviceName, UNNAMED } from "../../shared/names.ts";
import type { NetworkSummary, PresenceNotify } from "../../shared/types.ts";

let last = { networkId: "", attemptedAt: 0 };
let looking = false;

/** Called once a minute. Checks who's on this network, as often as it's set to, and says who came or went. */
export async function checkPresence(look: typeof lookAround = lookAround) {
  const network = store.connection === "known" ? store.networks.find((n) => n.id === store.currentNetworkId) : undefined;
  // Scans and tests are left alone. A device needs to be silent for much longer than they take to count as gone
  if (!network || looking || busy() || live.closing) return;
  const attemptedAt = last.networkId === network.id ? last.attemptedAt : 0;
  if (!presenceDue({ minutes: network.presence.minutes, attemptedAt, now: Date.now() })) return;
  looking = true;
  last = { networkId: network.id, attemptedAt: Date.now() };
  try {
    const stayed = await holdNetwork();
    const check = await look(await localNetwork(), store.answerPings(), store.presenceCheckedAt(network.id));
    await stayed();
    if (live.networkBlocked) {
      live.networkBlocked = false;
      publishState();
    }
    let moved: Movement[] = [];
    const saved = await whileOn(network.id, (on) => {
      // It may have been turned off while this ran
      if (store.networks.find((n) => n.id === network.id)?.presence.minutes) moved = store.savePresence(on, check);
    });
    if (!saved || !moved.length) return;
    announce(network.id, moved);
    publishState();
  } catch (e) {
    if (!(e instanceof LocalNetworkBlockedError)) throw e;
    // Otherwise it would look as if it were still checking
    if (!live.networkBlocked && !live.closing) {
      live.networkBlocked = true;
      publishState();
    }
  } finally {
    looking = false;
  }
}

/** What to say about a device: its own setting, or else the network's, which is only for devices you haven't trusted. */
export const alertsFor = (network: NetworkSummary, k: KnownDevice | undefined): PresenceNotify => (k?.seenHere ? k.notify : null) ?? (k?.trusted ? "off" : network.presence.notify);

/** Its name, including for a device a scan may not have found yet */
const nameOf = (mac: string, k: KnownDevice | undefined) => {
  const name = deviceName({ nickname: k?.nickname ?? null, hostname: k?.hostname ?? null, upnp: { friendlyName: k?.upnpName ?? undefined }, vendor: lookupVendor(mac) });
  return name === UNNAMED && isRandomizedMac(mac) ? `${UNNAMED} with a private address` : name;
};

function announce(networkId: string, moved: Movement[]) {
  if (!live.desktop || live.closing || !store.settings.notifications) return;
  const network = store.networks.find((n) => n.id === networkId);
  if (!network) return;
  const known = store.known;
  const wanted: NamedMovement[] = [];
  for (const m of moved) {
    const k = known[m.mac];
    const alerts = alertsFor(network, k);
    if (alerts !== "both" && alerts !== (m.type === "joined" ? "joins" : "leaves")) continue;
    // A scan that has just found a new device has already said so
    const justScanned = !!k?.seenHere && k.review === "needed" && Math.abs(Date.parse(m.startedAt) - Date.parse(k.firstSeen)) < network.presence.goneMinutes * 60_000;
    if (m.type === "joined" && justScanned && !k.notify) continue;
    wanted.push({ ...m, name: nameOf(m.mac, k), scanned: !!k?.seenHere });
  }
  const news = describeMovements(wanted, network.name, Date.now());
  if (!news) return;
  live.desktop.onNews(news);
  store.markAnnounced(networkId, wanted.filter((m) => m.type === "joined"));
}
