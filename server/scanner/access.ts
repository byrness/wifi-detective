import { connectError } from "../net/tcp.ts";
import { multicastError } from "../net/udp.ts";

/**
 * macOS asks people to allow each app onto the local network. Until they do, every connection to a device fails
 * at once with "no route to host", while the ARP table still lists devices. A scan would then look complete and
 * safe without having checked anything, so scans confirm access first and stop if it's blocked.
 */
export class LocalNetworkBlockedError extends Error {
  constructor() {
    super("macOS is blocking access to your local network");
  }
}

const NO_ROUTE = "EHOSTUNREACH";

/**
 * True when macOS is refusing local network access. `ips` are devices from the ARP table, leaving out this computer
 * and the router (which stays reachable). If any of them gives a different result, access isn't blocked.
 */
export async function localNetworkBlocked(ips: string[]): Promise<boolean> {
  const [multicast, ...hosts] = await Promise.all([multicastError(), ...ips.slice(0, 32).map((ip) => connectError(ip, 80))]);
  return hosts.length ? hosts.every((code) => code === NO_ROUTE) : multicast === NO_ROUTE;
}

/** Waits a short while for the person to answer the macOS prompt; throws if access is still blocked. */
export async function requireLocalNetwork(ips: string[], onWaiting: () => void, waitMs = 20_000) {
  const deadline = Date.now() + waitMs;
  while (await localNetworkBlocked(ips)) {
    if (Date.now() >= deadline) throw new LocalNetworkBlockedError();
    onWaiting();
    await new Promise((r) => setTimeout(r, 1000));
  }
}
