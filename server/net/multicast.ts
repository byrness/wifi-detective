import dgram from "node:dgram";
import multicastDns from "multicast-dns";
import { mapLimit } from "../scanner/util.ts";
import { fetchText } from "./http.ts";

/** Asking the whole network at once which devices are there. */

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
    } catch (e) {
      console.error("Bonjour search couldn't start:", (e as NodeJS.ErrnoException).code ?? (e as Error).name);
      resolve(hosts);
      return;
    }
    // Once for each kind of problem. Only the Mac's own errors have a syscall: a garbled reply isn't worth noting
    const noted = new Set<string>();
    const noteProblem = ({ code, syscall }: NodeJS.ErrnoException) => {
      if (!code || !syscall || noted.has(code)) return;
      noted.add(code);
      console.error("Bonjour search had a problem:", code);
    };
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
    mdns.on("error", noteProblem);
    mdns.on("warning", noteProblem);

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

/** Send UPnP M-SEARCH and collect replies; then fetch each device description XML. If the search is cut short, gives what it found. */
export function ssdpDiscover(durationMs = 3000, to = { address: "239.255.255.250", port: 1900 }): Promise<Map<string, SsdpDevice>> {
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
    let again: NodeJS.Timeout | undefined;
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      clearTimeout(again); // sending on a closed socket throws, which would stop the app
      clearTimeout(end);
      sock.close();
      void describe().finally(() => resolve(found));
    };
    const end = setTimeout(finish, durationMs);
    sock.on("error", (e: NodeJS.ErrnoException) => {
      console.error("UPnP search stopped early:", e.code ?? e.name); // not the message, which can include addresses
      finish();
    });

    const sendAll = () => {
      for (const st of ["ssdp:all", "upnp:rootdevice", "urn:schemas-upnp-org:device:InternetGatewayDevice:1"]) {
        sock.send(search(st), to.port, to.address, () => {});
      }
    };
    sock.bind(() => {
      sendAll();
      again = setTimeout(sendAll, Math.min(1000, durationMs / 2)); // UDP is lossy; a second round catches sleepy responders
    });

    const describe = async () => {
      await mapLimit([...found.values()], 8, async (d) => {
        if (!d.location) return;
        try {
          const { text: xml } = await fetchText(d.location, { timeoutMs: 2000 });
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
  });
}
