import dgram from "node:dgram";
import { Resolver } from "node:dns/promises";
import { createRequire } from "node:module";
import multicastDns from "multicast-dns";
import { run, normalizeMac, mapLimit, readText } from "./util.ts";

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
      const out = await run("ping", ["-c", "2", "-i", "0.2", "-W", "700", "-o", ip], 4000).catch(() => "");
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
  const out = await run("arp", ["-an"]);
  const entries: ArpEntry[] = [];
  for (const line of out.split("\n")) {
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
export async function currentAddress(mac: string, lastIp: string, iface: string): Promise<string> {
  const isAt = async (ip: string) => {
    await run("ping", ["-c", "1", "-t", "1", ip]).catch(() => ""); // refreshes the ARP table, even if it ignores pings
    return (await readArpTable(iface)).some((e) => e.ip === ip && e.mac === mac);
  };
  if (await isAt(lastIp)) return lastIp;
  const moved = (await readArpTable(iface)).find((e) => e.mac === mac && e.ip !== lastIp);
  if (moved && (await isAt(moved.ip))) return moved.ip;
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

export interface MdnsHost {
  hostname?: string;
  services: Set<string>;
}

/** Browse Bonjour/mDNS for a few seconds, collecting hostnames and advertised services per IP. */
export function mdnsBrowse(durationMs = 4000): Promise<Map<string, MdnsHost>> {
  return new Promise((resolve) => {
    const hosts = new Map<string, MdnsHost>();
    const nameToIp = new Map<string, string>();
    const pendingSrv: { target: string; service: string }[] = [];
    let mdns: ReturnType<typeof multicastDns>;
    try {
      mdns = multicastDns();
    } catch {
      resolve(hosts);
      return;
    }
    const get = (ip: string) => {
      let h = hosts.get(ip);
      if (!h) hosts.set(ip, (h = { services: new Set() }));
      return h;
    };
    const queried = new Set<string>();

    mdns.on("response", (res, rinfo) => {
      const records = [...res.answers, ...(res.additionals ?? [])];
      for (const r of records) {
        if (r.type === "A" && typeof r.data === "string") {
          nameToIp.set(r.name, r.data);
          const h = get(r.data);
          if (!h.hostname) h.hostname = r.name;
        } else if (r.type === "PTR" && typeof r.data === "string") {
          if (r.name === "_services._dns-sd._udp.local") {
            if (!queried.has(r.data)) {
              queried.add(r.data);
              mdns.query({ questions: [{ name: r.data, type: "PTR" }] });
            }
          } else {
            get(rinfo.address).services.add(r.name.replace(/\.local$/, ""));
          }
        } else if (r.type === "SRV" && r.data && typeof r.data === "object" && "target" in r.data) {
          pendingSrv.push({ target: r.data.target, service: r.name.split(".").slice(1).join(".") });
        }
      }
      // Any response at all tells us the source host speaks mDNS
      get(rinfo.address);
    });
    mdns.on("error", () => {});

    mdns.query({ questions: [{ name: "_services._dns-sd._udp.local", type: "PTR" }] });
    for (const t of [1000, 2500]) setTimeout(() => mdns.query({ questions: [{ name: "_services._dns-sd._udp.local", type: "PTR" }] }), t);

    setTimeout(() => {
      for (const { target, service } of pendingSrv) {
        const ip = nameToIp.get(target);
        if (ip) get(ip).services.add(service.replace(/\.local$/, ""));
      }
      try {
        mdns.destroy();
      } catch {
        /* ignore */
      }
      for (const h of hosts.values())
        for (const svc of h.services) if (!/^_[\w-]+\._(tcp|udp)$/.test(svc)) h.services.delete(svc);
      for (const [ip, h] of hosts) if (!h.hostname && h.services.size === 0) hosts.delete(ip);
      resolve(hosts);
    }, durationMs);
  });
}

export interface SsdpDevice {
  server?: string;
  location?: string;
  /** Every description it announced. A router can have several, and only one lists its forwarding service */
  locations: Set<string>;
  st: Set<string>;
  friendlyName?: string;
  manufacturer?: string;
  model?: string;
}

/** Send UPnP M-SEARCH and collect replies; then fetch each device description XML. */
export function ssdpDiscover(durationMs = 3000): Promise<Map<string, SsdpDevice>> {
  return new Promise((resolve) => {
    const found = new Map<string, SsdpDevice>();
    const sock = dgram.createSocket({ type: "udp4", reuseAddr: true });
    const search = (st: string) =>
      Buffer.from(
        `M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: "ssdp:discover"\r\nMX: 2\r\nST: ${st}\r\n\r\n`,
      );

    sock.on("message", (msg, rinfo) => {
      const text = msg.toString();
      const header = (h: string) => text.match(new RegExp(`^${h}:\\s*(.*)$`, "im"))?.[1]?.trim();
      let d = found.get(rinfo.address);
      if (!d) found.set(rinfo.address, (d = { st: new Set(), locations: new Set() }));
      d.server ??= header("SERVER");
      const loc = header("LOCATION");
      // Only follow description URLs that point back at the replying device
      try {
        if (loc && new URL(loc).hostname === rinfo.address) {
          d.location ??= loc;
          d.locations.add(loc);
        }
      } catch {
        /* malformed URL */
      }
      const st = header("ST");
      if (st) d.st.add(st);
    });
    sock.on("error", () => {
      sock.close();
      resolve(found);
    });

    const sendAll = () => {
      for (const st of ["ssdp:all", "upnp:rootdevice", "urn:schemas-upnp-org:device:InternetGatewayDevice:1"]) {
        sock.send(search(st), 1900, "239.255.255.250", () => {});
      }
    };
    sock.bind(() => {
      sendAll();
      setTimeout(sendAll, 1000); // UDP is lossy; a second round catches sleepy responders
    });

    const describe = async () => {
      try {
        sock.close();
      } catch {
        /* ignore */
      }
      await mapLimit([...found.values()], 8, async (d) => {
        if (!d.location) return;
        try {
          const res = await fetch(d.location, { signal: AbortSignal.timeout(2000) });
          const xml = await readText(res);
          const tag = (t: string) => xml.match(new RegExp(`<${t}>([^<]*)</${t}>`))?.[1]?.trim();
          d.friendlyName = tag("friendlyName");
          d.manufacturer = tag("manufacturer");
          d.model = tag("modelName") ?? tag("modelDescription");
          // Root device type tells us if this is a gateway exposing port-mapping control
          if (/InternetGatewayDevice/.test(xml)) d.st.add("urn:schemas-upnp-org:device:InternetGatewayDevice:1");
        } catch {
          /* unreachable description */
        }
      });
    };
    setTimeout(() => void describe().finally(() => resolve(found)), durationMs);
  });
}
