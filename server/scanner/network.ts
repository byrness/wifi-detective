import os from "node:os";
import { printed, run } from "../net/command.ts";
import { fetchText } from "../net/http.ts";
import { normalizeMac } from "./util.ts";
import type { NetworkInfo, WifiInfo } from "../../shared/types.ts";

export function ipToInt(ip: string): number {
  return ip.split(".").reduce((acc, o) => (acc << 8) + Number(o), 0) >>> 0;
}

export function intToIp(n: number): string {
  return [24, 16, 8, 0].map((s) => (n >>> s) & 255).join(".");
}

function maskToPrefix(mask: string): number {
  return ipToInt(mask).toString(2).replace(/0/g, "").length;
}

async function defaultRoute(): Promise<{ gateway: string | null; iface: string | null }> {
  const out = printed(await run("route", ["-n", "get", "default"]));
  const gateway = out.match(/gateway:\s+(\S+)/)?.[1] ?? null;
  const iface = out.match(/interface:\s+(\S+)/)?.[1] ?? null;
  return { gateway, iface };
}

async function dnsServers(): Promise<string[]> {
  const out = printed(await run("scutil", ["--dns"]));
  const servers = new Set<string>();
  // Only the first resolver block is the system default; later ones are scoped (mDNS, VPN, etc.)
  const first = out.split(/\nresolver #2/)[0] ?? out;
  for (const m of first.matchAll(/nameserver\[\d+\]\s*:\s*(\S+)/g)) servers.add(m[1]!);
  return [...servers];
}

async function wifiInfo(iface: string): Promise<WifiInfo | null> {
  const wifi = await run("system_profiler", ["SPAirPortDataType"], 20_000);
  if (!wifi.ok) return null;
  const ifaceBlock = wifi.text.split(new RegExp(`\\n\\s+${iface}:\\n`))[1];
  if (!ifaceBlock) return null;
  const status = ifaceBlock.match(/Status:\s*(.+)/)?.[1]?.trim();
  const [currentPart, otherPart = ""] = ifaceBlock.split(/Other Local Wi-Fi Networks:/);
  const current = currentPart!.split(/Current Network Information:/)[1] ?? "";

  const parseSignal = (s: string) => {
    const m = s.match(/Signal \/ Noise:\s*(-?\d+) dBm \/ (-?\d+) dBm/);
    return m ? { signal: Number(m[1]), noise: Number(m[2]) } : null;
  };
  const field = (block: string, name: string) =>
    block.match(new RegExp(`${name}:\\s*(.+)`))?.[1]?.trim() ?? null;

  const ssidRaw = current.match(/^\s+(.+):\s*$/m)?.[1]?.trim() ?? null;
  const sig = parseSignal(current);

  const nearbyNetworks = otherPart
    .split(/\n\s{12}\S.*:\s*\n/)
    .slice(1)
    .map((block) => ({
      security: field(block, "Security"),
      channel: field(block, "Channel"),
      signalDbm: parseSignal(block)?.signal ?? null,
    }));

  return {
    connected: status === "Connected",
    ssid: ssidRaw && ssidRaw !== "<redacted>" ? ssidRaw : null,
    security: field(current, "Security"),
    phyMode: field(current, "PHY Mode"),
    channel: field(current, "Channel"),
    signalDbm: sig?.signal ?? null,
    noiseDbm: sig?.noise ?? null,
    txRate: Number(field(current, "Transmit Rate")) || null,
    nearbyNetworks,
  };
}

async function publicIp(): Promise<string | null> {
  try {
    const { ok, text } = await fetchText("https://api.ipify.org", { timeoutMs: 3000, maxBytes: 100 });
    return ok ? text.trim() : null;
  } catch {
    return null;
  }
}

/** Interfaces that carry traffic to somewhere else, such as a VPN's. The devices around this Mac aren't on them. */
export const isTunnel = (iface: string) => /^(utun|ipsec|ppp|gif|stf)\d/.test(iface);

export class VpnError extends Error {
  constructor() {
    super("A VPN is carrying this Mac’s traffic, so the scan couldn’t reach the devices on your network. Turn the VPN off, then scan again.");
  }
}

/** Throws if there's nothing here a scan could check, because it would then look as if nothing were wrong. */
export function requireScannable(net: Pick<NetworkInfo, "interface" | "cidr" | "ip">) {
  if (isTunnel(net.interface)) throw new VpnError();
  if (!hostsToScan(net).length) throw new Error("This network has no room for other devices, so there’s nothing to check.");
}

export type LocalNetwork = Awaited<ReturnType<typeof localNetwork>>;

/** The interface, address and range this Mac is using, and its router's address. Quick, and needs no permission. */
export async function localNetwork() {
  const route = await defaultRoute();
  const ifaces = os.networkInterfaces();
  let ifaceName = route.iface;
  let addr = ifaceName ? ifaces[ifaceName]?.find((a) => a.family === "IPv4" && !a.internal) : undefined;
  if (!addr) {
    for (const [name, list] of Object.entries(ifaces)) {
      const found = list?.find((a) => a.family === "IPv4" && !a.internal);
      if (found) {
        ifaceName = name;
        addr = found;
        break;
      }
    }
  }
  if (!addr || !ifaceName) throw new Error("No active IPv4 network interface found");

  const prefix = maskToPrefix(addr.netmask);
  const network = intToIp((ipToInt(addr.address) & ipToInt(addr.netmask)) >>> 0);
  return {
    interface: ifaceName,
    ip: addr.address,
    mac: addr.mac && addr.mac !== "00:00:00:00:00:00" ? normalizeMac(addr.mac) : null,
    netmask: addr.netmask,
    cidr: `${network}/${prefix}`,
    gateway: route.gateway,
  };
}

export async function getNetworkInfo(): Promise<NetworkInfo> {
  const local = await localNetwork();
  const [dns, wifi, pub] = await Promise.all([dnsServers(), wifiInfo(local.interface), publicIp()]);

  return {
    ...local,
    dnsServers: dns,
    publicIp: pub,
    wifi,
  };
}

/** Host addresses to sweep. Large subnets are capped to the /24 around our own address. */
export function hostsToScan(net: Pick<NetworkInfo, "cidr" | "ip">): string[] {
  const [base, prefixStr] = net.cidr.split("/");
  let prefix = Number(prefixStr);
  let start = ipToInt(base!);
  if (prefix < 24) {
    prefix = 24;
    start = (ipToInt(net.ip) & 0xffffff00) >>> 0;
  }
  const size = 2 ** (32 - prefix);
  const hosts: string[] = [];
  for (let i = 1; i < size - 1; i++) hosts.push(intToIp(start + i));
  return hosts;
}
