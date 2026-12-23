import { stillOn } from "../current-network.ts";
import { readUsage } from "../routers/line.ts";
import { readSignal } from "../scanner/health.ts";
import { localNetwork } from "../scanner/network.ts";
import { signalDue, usageDue } from "../schedule.ts";
import { store } from "../store.ts";

/** The network to keep a reading for. Only ones that have been scanned */
const scannedNetwork = () => (store.connection === "known" ? store.currentNetworkId : null);

let signalCheckedAt = 0;
/** Called once a minute. Notes this Mac's Wi-Fi signal for the Health page, as often as Settings says. */
export async function recordSignal() {
  const networkId = scannedNetwork();
  if (!networkId || !signalDue({ minutes: store.settings.signalMinutes, checkedAt: signalCheckedAt, now: Date.now() })) return;
  signalCheckedAt = Date.now();
  const net = await localNetwork().catch(() => null);
  const dbm = net ? await readSignal(net.interface) : null;
  // It may have moved to another network, or that network may have been deleted, in the meantime
  if (dbm !== null && (await stillOn(networkId))) store.saveSignal(networkId, new Date().toISOString(), dbm);
}

let usageCheck = { networkId: "", checkedAt: 0, failed: false };
let readingUsage = false;
/** Called once a minute. Notes the router's data totals for the Health page, as often as Settings says, if a router here counts them. */
export async function recordUsage() {
  const networkId = scannedNetwork();
  if (!networkId || readingUsage) return;
  // Straight away after joining a network
  const last = usageCheck.networkId === networkId ? usageCheck : { checkedAt: 0, failed: false };
  if (!usageDue({ minutes: store.settings.usageMinutes, ...last, known: store.hasUsage(networkId), now: Date.now() })) return;
  readingUsage = true;
  try {
    const net = await localNetwork().catch(() => null);
    const reading = net && (await readUsage(net.gateway));
    if (!(await stillOn(networkId))) return;
    usageCheck = { networkId, checkedAt: Date.now(), failed: !reading };
    if (reading) store.saveUsage(networkId, reading);
  } finally {
    readingUsage = false;
  }
}
