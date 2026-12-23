import type { DeviceLink } from "../../shared/types.ts";
import type { LineReading, RouterAdapter, Traffic } from "./adapter.ts";
import { cell } from "./html.ts";

/** AT&T's fiber gateway, made by Nokia and Humax. Its status pages need no password. */
export const attBgw320: RouterAdapter = {
  name: "AT&T BGW320",

  async detect(router) {
    const page = await router.get("/cgi-bin/sysinfo.ha");
    const model = page && cell(page, "Model Number");
    return model && /^BGW320-\d{1,4}$/.test(model) ? model : null;
  },

  async readDevices(router) {
    // It takes about 15 seconds, because the list keeps hundreds of devices that have left
    const page = await router.get("/cgi-bin/devices.ha", { timeoutMs: 45_000 });
    return page === null ? null : parseDevices(page);
  },

  line: {
    provider: "AT&T",
    async read(router) {
      const page = await router.get("/cgi-bin/broadbandstatistics.ha");
      return page === null ? null : parseLine(page);
    },
    async readTraffic(router) {
      const [page, about] = await Promise.all([router.get("/cgi-bin/broadbandstatistics.ha"), router.get("/cgi-bin/sysinfo.ha")]);
      return page === null ? null : parseTraffic(page, about ?? "");
    },
  },
};

/** The IPv6 table after it has some of the same headings */
const ipv4Table = (html: string) => html.split(">IPv4 Statistics<")[1]?.split(">IPv6 Statistics<")[0] ?? "";
const count = (html: string, heading: string) => {
  const text = cell(html, heading);
  return text && /^\d+$/.test(text) ? Number(text) : null;
};

/** The page counts bytes for IPv4 only */
function parseTraffic(html: string, about: string): Traffic | null {
  const ipv4 = ipv4Table(html);
  const [received, sent] = [count(ipv4, "Receive Bytes"), count(ipv4, "Transmit Bytes")];
  if (received === null || sent === null) return null;
  // Days, hours, minutes and seconds, as "03:00:21:30"
  const up = /^(\d+):(\d\d):(\d\d):(\d\d)$/.exec(cell(about, "Time Since Last Reboot") ?? "");
  return { received, sent, uptimeSeconds: up && ((Number(up[1]) * 24 + Number(up[2])) * 60 + Number(up[3])) * 60 + Number(up[4]) };
}

function parseLine(html: string): LineReading | null {
  const state = cell(html, "Broadband Connection")?.toLowerCase();
  if (state !== "up" && state !== "down") return null;
  const ipv4 = ipv4Table(html);
  const [received, sent] = [count(ipv4, "Receive Errors"), count(ipv4, "Transmit Errors")];
  return { up: state === "up", errors: received === null || sent === null ? null : received + sent };
}

function parseDevices(html: string): Map<string, DeviceLink> | null {
  const links = new Map<string, DeviceLink>();
  let understood = false;
  for (const part of html.split(/(?=>MAC Address<\/th>)/).slice(1)) {
    const mac = cell(part, "MAC Address");
    const status = cell(part, "Status");
    // The Wi-Fi name comes last and can be anything, so it's cut off before looking for the rest
    const connection = cell(part, "Connection Type")?.split(/Type:|Name:/)[0]!.replace(/^<pre[^>]*>/, "");
    if (!mac || !connection || (status !== "on" && status !== "off")) continue;
    // "Ethernet LAN-2", or "5G Ethernet" for its faster port
    const type = connection.startsWith("Wi-Fi") ? "wifi" : /^(\S+ )?Ethernet/.test(connection) ? "ethernet" : null;
    if (!type) continue;
    understood = true;
    if (status === "off") continue;
    if (type === "ethernet") {
      links.set(mac, { type, band: null, strength: null, reading: null });
      continue;
    }
    const bars = /alt="Wi-Fi ([0-5]) bars?"/.exec(connection)?.[1];
    links.set(mac, {
      type,
      band: /\b(2\.4|5|6) GHz/.exec(connection)?.[0] ?? null,
      strength: bars === undefined ? null : Number(bars) <= 2 ? "weak" : bars === "3" ? "fair" : "strong",
      reading: bars === undefined ? null : `${bars} of 5 bars`,
    });
  }
  return understood ? links : null;
}
