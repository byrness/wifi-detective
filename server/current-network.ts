import { live, publishState } from "./live.ts";
import { readConnection, sameConnection, type Connection } from "./scanner/connection.ts";
import { localNetwork } from "./scanner/network.ts";
import { store } from "./store.ts";
import type { OnNetwork, Stayed } from "./store/on-network.ts";

const CHANGED = "Your Mac’s network changed, so there’s no result to save. Try again in a moment.";

let connection: Connection | null | undefined;
let lookingUp = false;
let retries = 0;
/** Recent changes, so something that takes a while can tell whether the Mac left and came back */
const moves: { at: number; to: Connection | null }[] = [];

/** Looks up which network this Mac is on, and tells the dashboard if it changed. */
export async function watchConnection() {
  if (lookingUp || live.closing) return;
  lookingUp = true;
  try {
    const now = await readConnection();
    if (now === undefined) {
      // Just joined a network and the router isn't known yet: look again shortly, a few times
      if (!live.closing && retries++ < 5) setTimeout(() => void watchConnection(), 2000);
      return;
    }
    retries = 0;
    if (sameConnection(now, connection)) return;
    connection = now;
    moves.push({ at: Date.now(), to: now });
    if (moves.length > 100) moves.shift();
    store.setConnection(now);
    if (!live.closing) publishState();
  } finally {
    lookingUp = false;
  }
}

/** Looks for itself, because the connection the app last saw may be out of date while it's still working out a new one. */
async function stillOn(networkId: string): Promise<boolean> {
  const now = await readConnection();
  return !live.closing && !!now && sameConnection(now, connection) && store.currentNetworkId === networkId;
}

export async function requireSameNetwork(networkId: string) {
  if (!(await stillOn(networkId)) && !live.closing) throw new Error(CHANGED);
}

/**
 * Checks the Mac is on this network, then saves something to it. `save` can't wait for anything, so the Mac can't move
 * in between. False if it has moved or the app is closing, and then nothing is saved.
 */
export async function whileOn(networkId: string, save: (on: OnNetwork) => void): Promise<boolean> {
  if (!(await stillOn(networkId))) return false;
  save({ id: networkId } as OnNetwork);
  return true;
}

/** The same, for something the person is waiting for: it throws if the Mac has moved. */
export async function saveOn(networkId: string, save: (on: OnNetwork) => void) {
  if (!(await whileOn(networkId, save)) && !live.closing) throw new Error(CHANGED);
}

/**
 * For work that takes a while: notes the network this Mac is on now, and returns a check that it never left. Works on a
 * network that hasn't been saved yet. An unknown router address matches any, since the range still has to match.
 */
export async function holdNetwork(): Promise<() => Promise<Stayed>> {
  const look = async () => {
    const [net, now] = await Promise.all([localNetwork(), readConnection()]);
    return { cidr: net.cidr, gateway: net.gateway, routerMac: now?.routerMac ?? null };
  };
  const start = await look();
  const since = Date.now();
  const same = (c: Connection | null) => !!c && c.cidr === start.cidr && (!c.routerMac || !start.routerMac || c.routerMac === start.routerMac);
  return async () => {
    const now = await look().catch(() => null);
    if (!same(now) || now!.gateway !== start.gateway || moves.some((m) => m.at > since && !same(m.to))) throw new Error(CHANGED);
    return {} as Stayed;
  };
}
