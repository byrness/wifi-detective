import { isTunnel, localNetwork } from "./network.ts";
import { readArpTable } from "./discovery.ts";
import { run, startCommand, type Started } from "../net/command.ts";

/** Which network this Mac is on, in the terms networks are saved by: its router and address range. */
export interface Connection {
  routerMac: string | null;
  cidr: string;
  /** A VPN carries this Mac's traffic, so the network around it can't be seen */
  vpn?: true;
}

/**
 * Looks up the network this Mac is on now, without scanning. Null when it isn't on one. Undefined when it can't
 * tell yet: just after joining a network the router may not be in the ARP table.
 */
export async function readConnection(): Promise<Connection | null | undefined> {
  const net = await localNetwork().catch(() => null);
  if (!net) return null;
  if (isTunnel(net.interface)) return { routerMac: null, cidr: net.cidr, vpn: true };
  if (!net.gateway) return { routerMac: null, cidr: net.cidr };
  const router = async () => (await readArpTable(net.interface).catch(() => [])).find((e) => e.ip === net.gateway)?.mac;
  let mac = await router();
  if (!mac) {
    // One ping puts the router in the ARP table
    await run("ping", ["-c", "1", "-t", "1", net.gateway]);
    mac = await router();
  }
  return mac ? { routerMac: mac, cidr: net.cidr } : undefined;
}

export const sameConnection = (a: Connection | null | undefined, b: Connection | null | undefined) =>
  a === b || (!!a && !!b && a.routerMac === b.routerMac && a.cidr === b.cidr && a.vpn === b.vpn);

/** Keys macOS updates when the Mac's network changes: the main route and router, and each interface's address. */
const SCUTIL_COMMANDS = ["n.add State:/Network/Global/IPv4", "n.add State:/Network/Interface/[^/]+/IPv4 pattern", "n.watch", ""].join("\n");

export interface Watcher {
  stop: () => void;
}

/**
 * Calls back soon after macOS reports a network change, instead of checking over and over. `scutil` prints
 * nothing while it sets up, so any line it prints is a change. Changes come in bursts, and the new router can take
 * a moment to appear in the ARP table, so it waits until things are quiet. If scutil stops, it's started again.
 */
export function watchNetworkChanges(
  onChange: () => void,
  { command = "scutil", args = [] as string[], input = SCUTIL_COMMANDS, quietMs = 1000, restartMs = 5000 } = {},
): Watcher {
  let child: Started | null = null;
  let timer: NodeJS.Timeout | undefined;
  let restart: NodeJS.Timeout | undefined;
  let stopped = false;

  const start = () => {
    if (stopped) return;
    child = startCommand(command, args);
    child.stdin!.write(input); // left open: scutil stops watching when its input ends
    child.stdout!.on("data", () => {
      clearTimeout(timer);
      timer = setTimeout(onChange, quietMs);
    });
    child.on("error", () => {}); // reported through "exit"
    child.on("exit", () => {
      child = null;
      if (!stopped) restart = setTimeout(start, restartMs);
    });
  };
  start();

  return {
    stop() {
      stopped = true;
      clearTimeout(timer);
      clearTimeout(restart);
      child?.kill();
    },
  };
}
