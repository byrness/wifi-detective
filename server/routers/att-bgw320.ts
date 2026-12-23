import type { DeviceLink } from "../../shared/types.ts";
import type { LineReading, RouterAdapter } from "./adapter.ts";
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
  },
};

function parseLine(html: string): LineReading | null {
  const state = cell(html, "Broadband Connection")?.toLowerCase();
  if (state !== "up" && state !== "down") return null;
  // The IPv6 table after it has a heading in common
  const ipv4 = html.split(">IPv4 Statistics<")[1]?.split(">IPv6 Statistics<")[0] ?? "";
  const counts = ["Receive Errors", "Transmit Errors"].map((heading) => cell(ipv4, heading));
  return { up: state === "up", errors: counts.every((c) => c !== null && /^\d+$/.test(c)) ? counts.reduce((sum, c) => sum + Number(c), 0) : null };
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
