import { Resolver } from "node:dns/promises";
import { createRequire } from "node:module";
import { printed, run } from "../net/command.ts";
import { normalizeMac, mapLimit } from "./util.ts";
import type { ConfirmedAddress } from "./confirmed-address.ts";

const require = createRequire(import.meta.url);
const ouiData: Record<string, string> = require("oui-data");

/**
 * IEEE assigns three block sizes: MA-L (24-bit prefix, 6 hex digits), MA-M (28-bit, 7) and MA-S (36-bit, 9).
 * MA-M/MA-S blocks sit inside large blocks registered to "IEEE Registration Authority", so match the
 * longest prefix first to get the real manufacturer.
 */
export function lookupVendor(mac: string): string | null {
  const hex = mac.replace(/[:-]/g, "").toUpperCase();
  for (const len of [9, 7, 6]) {
    const entry = ouiData[hex.slice(0, len)];
    if (!entry) continue;
    const name = entry.split("\n")[0]!.trim();
    if (len === 6 && /^IEEE Registration Authority$/i.test(name)) return null; // sub-block not in our data
    return name;
  }
  return null;
}

/**
 * Ping every host so the OS populates its ARP cache (devices that ignore ICMP still answer ARP).
 * Returns the TTL of each host that replied, a cheap operating-system hint.
 */
export async function pingSweep(hosts: string[], onProgress: (done: number) => void): Promise<Map<string, number>> {
  const ttls = new Map<string, number>();
  await mapLimit(
    hosts,
    48,
    async (ip) => {
      const out = printed(await run("ping", ["-c", "2", "-i", "0.2", "-W", "700", "-o", ip], 4000));
      const ttl = out.match(/ttl=(\d+)/)?.[1];
      if (ttl) ttls.set(ip, Number(ttl));
    },
    onProgress,
  );
  return ttls;
}

export interface ArpEntry {
  ip: string;
  mac: string;
}

export async function readArpTable(iface: string): Promise<ArpEntry[]> {
  const arp = await run("arp", ["-an"]);
  if (!arp.ok) throw new Error("Couldn’t read this Mac’s list of devices");
  const entries: ArpEntry[] = [];
  for (const line of arp.text.split("\n")) {
    const m = line.match(/\((\d+\.\d+\.\d+\.\d+)\) at ([0-9a-f:]+) on (\S+)/i);
    if (!m || m[3] !== iface) continue;
    const mac = normalizeMac(m[2]!);
    const firstOctet = parseInt(mac.slice(0, 2), 16);
    if (mac === "ff:ff:ff:ff:ff:ff" || firstOctet & 1) continue; // broadcast / multicast
    entries.push({ ip: m[1]!, mac });
  }
  return entries;
}

/**
 * Where a device is now, since routers can give its old address to another device. `lastIp` is where the last scan
 * found it. Throws if it can't be found, because results from whatever is there instead would be put down to it.
 */
export async function currentAddress(mac: string, lastIp: string, iface: string): Promise<ConfirmedAddress> {
  const isAt = async (ip: string) => {
    await run("ping", ["-c", "1", "-t", "1", ip]); // refreshes the ARP table, even if it ignores pings
    return (await readArpTable(iface)).some((e) => e.ip === ip && e.mac === mac);
  };
  if (await isAt(lastIp)) return lastIp as ConfirmedAddress;
  const moved = (await readArpTable(iface)).find((e) => e.mac === mac && e.ip !== lastIp);
  if (moved && (await isAt(moved.ip))) return moved.ip as ConfirmedAddress;
  throw new Error("Couldn’t find this device at its last address. It may be asleep, off or using a new address. Scan the network, then try again.");
}

/** Many home routers answer reverse lookups with the DHCP client name. */
export async function reverseLookup(ips: string[], dnsServer: string | null): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  const resolver = new Resolver({ timeout: 1000, tries: 1 });
  if (dnsServer) resolver.setServers([dnsServer]);
  await mapLimit(ips, 16, async (ip) => {
    try {
      const [name] = await resolver.reverse(ip);
      // Keep just the host label ("printer.example.net" -> "printer")
      if (name) names.set(ip, name.replace(/\.$/, "").split(".")[0]!);
    } catch {
      /* no PTR */
    }
  });
  return names;
}
