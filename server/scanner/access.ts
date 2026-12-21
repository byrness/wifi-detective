import dgram from "node:dgram";
import net from "node:net";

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

/** Error code from a TCP connection attempt, or null if it connected or got no reply in time. */
function connectError(ip: string, port: number): Promise<string | null> {
  return new Promise((resolve) => {
    const sock = net.connect({ host: ip, port });
    const done = (code: string | null) => {
      sock.destroy();
      resolve(code);
    };
    sock.setTimeout(700, () => done(null));
    sock.once("connect", () => done(null));
    sock.once("error", (e: NodeJS.ErrnoException) => done(e.code ?? null));
  });
}

/** Error code from sending an ordinary Bonjour query, or null if it was sent. */
function multicastError(): Promise<string | null> {
  return new Promise((resolve) => {
    const sock = dgram.createSocket("udp4");
    const done = (code: string | null) => {
      sock.close();
      resolve(code);
    };
    sock.once("error", (e: NodeJS.ErrnoException) => done(e.code ?? null));
    // DNS question: PTR _services._dns-sd._udp.local
    const labels = ["_services", "_dns-sd", "_udp", "local"].map((l) => Buffer.concat([Buffer.from([l.length]), Buffer.from(l)]));
    const query = Buffer.concat([Buffer.from([0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0]), ...labels, Buffer.from([0, 0, 12, 0, 1])]);
    sock.send(query, 5353, "224.0.0.251", (e) => done(e ? ((e as NodeJS.ErrnoException).code ?? null) : null));
  });
}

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
