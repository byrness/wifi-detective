import { localNetwork } from "./network.ts";
import { readArpTable } from "./discovery.ts";
import { run } from "./util.ts";

/** Which network this Mac is on, in the terms networks are saved by: its router and address range. */
export interface Connection {
  routerMac: string | null;
  cidr: string;
}

/**
 * Looks up the network this Mac is on now, without scanning. Null when it isn't on one. Undefined when it can't
 * tell yet: just after joining a network the router may not be in the ARP table.
 */
export async function readConnection(): Promise<Connection | null | undefined> {
  const net = await localNetwork().catch(() => null);
  if (!net) return null;
  if (!net.gateway) return { routerMac: null, cidr: net.cidr };
  const router = async () => (await readArpTable(net.interface).catch(() => [])).find((e) => e.ip === net.gateway)?.mac;
  let mac = await router();
  if (!mac) {
    // One ping puts the router in the ARP table
    await run("ping", ["-c", "1", "-t", "1", net.gateway]).catch(() => "");
    mac = await router();
  }
  return mac ? { routerMac: mac, cidr: net.cidr } : undefined;
}

export const sameConnection = (a: Connection | null | undefined, b: Connection | null | undefined) =>
  a === b || (!!a && !!b && a.routerMac === b.routerMac && a.cidr === b.cidr);
