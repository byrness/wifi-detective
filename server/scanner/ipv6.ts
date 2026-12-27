import os from "node:os";
import { PORTS } from "./ports.ts";
import { run } from "../net/command.ts";
import { probe } from "../net/tcp.ts";
import { mapLimit, normalizeMac } from "./util.ts";
import type { NetworkInfo, OpenPort } from "../../shared/types.ts";

const isLinkLocal = (ip: string) => /^fe[89ab]/i.test(ip);
/** Addresses that work on the internet, not just at home */
export const isPublicIpv6 = (ip: string) => /^[23]/.test(ip);

export function ipv6Status(iface: string): NonNullable<NetworkInfo["ipv6"]> {
  const own = (os.networkInterfaces()[iface] ?? []).filter((a) => a.family === "IPv6").map((a) => a.address);
  return { enabled: own.length > 0, global: own.some(isPublicIpv6) };
}

/** Reads macOS's list of IPv6 neighbors: each address and the MAC address it belongs to. */
export function parseNdp(out: string, iface: string): { ip: string; mac: string }[] {
  const list: { ip: string; mac: string }[] = [];
  for (const line of out.split("\n")) {
    const [addr, mac, netif] = line.trim().split(/\s+/);
    if (!addr || !mac || netif !== iface || !/^([0-9a-f]{1,2}:){5}[0-9a-f]{1,2}$/i.test(mac)) continue;
    const full = normalizeMac(mac);
    if (full === "00:00:00:00:00:00" || parseInt(full.slice(0, 2), 16) & 1) continue; // unset or multicast
    list.push({ ip: addr.split("%")[0]!.toLowerCase(), mac: full });
  }
  return list;
}

export interface Ipv6Neighbors {
  /** Every known IPv6 address, by MAC address, ones that only work at home first */
  addresses: Map<string, string[]>;
  /** MAC addresses that answered just now */
  answered: Set<string>;
}

/**
 * Finds IPv6 devices. There are far too many IPv6 addresses to try each one, so this asks them all to answer a single
 * ping sent to everyone on the network, then reads which MAC address each reply came from.
 */
export async function findIpv6(iface: string): Promise<Ipv6Neighbors> {
  const replies = await run("ping6", ["-c", "3", "-i", "1", "-I", iface, "ff02::1"], 8000).catch(() => "");
  const live = new Set([...replies.matchAll(/bytes from ([0-9a-f:]+)/gi)].map((m) => m[1]!.toLowerCase()));
  const addresses = new Map<string, string[]>();
  const answered = new Set<string>();
  for (const { ip, mac } of parseNdp(await run("ndp", ["-an"]).catch(() => ""), iface)) {
    addresses.set(mac, [...new Set([...(addresses.get(mac) ?? []), ip])]);
    if (live.has(ip)) answered.add(mac);
  }
  for (const list of addresses.values()) list.sort((a, b) => Number(isLinkLocal(b)) - Number(isLinkLocal(a)));
  return { addresses, answered };
}

/** Tries the common ports over IPv6, at one address for each device. */
export async function scanIpv6Ports(targets: Map<string, string[]>, iface: string, onProgress: (done: number, total: number) => void): Promise<Map<string, number[]>> {
  const jobs = Object.keys(PORTS).flatMap((port) => [...targets].map(([mac, ips]) => ({ mac, ip: ips[0]!, port: Number(port) })));
  const open = new Map<string, number[]>();
  await mapLimit(
    jobs,
    128,
    async ({ mac, ip, port }) => {
      const address = isLinkLocal(ip) ? `${ip}%${iface}` : ip;
      if ((await probe(address, port, 900)) || (await probe(address, port, 900))) open.set(mac, [...(open.get(mac) ?? []), port]);
    },
    (done) => onProgress(done, jobs.length),
  );
  return open;
}

/** Combines what answered over each kind of address into one list of ports. */
export function mergeIpv6Ports(ipv4: OpenPort[], ipv6: number[]): OpenPort[] {
  const both = ipv4.map((p) => (ipv6.includes(p.port) ? { ...p, ipv6: "also" as const } : p));
  const only = ipv6.filter((port) => !ipv4.some((p) => p.port === port)).map((port) => ({ port, service: PORTS[port] ?? "Unknown", ipv6: "only" as const }));
  return [...both, ...only].sort((a, b) => a.port - b.port);
}
