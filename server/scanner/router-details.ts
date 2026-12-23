import http from "node:http";
import type { DeviceLink } from "../../shared/types.ts";

/*
 * Some routers list how each device is connected on a status page that needs no password. This only ever reads those
 * pages, and only from the router. AT&T's BGW320 is the one model known so far. Everything here treats the pages as
 * untrusted text: what doesn't look exactly as expected is left out.
 */

const MAX_PAGE = 3_000_000;

/** A page from the router, or null if it didn't send all of it in time. */
function readPage(ip: string, path: string, timeoutMs: number, port: number): Promise<string | null> {
  return new Promise((resolve) => {
    // The same pages are on HTTPS, but with a certificate that can't be checked, so it would be no safer
    const req = http.get({ host: ip, port, path, agent: false, signal: AbortSignal.timeout(timeoutMs) }, (res) => {
      if (res.statusCode !== 200) {
        resolve(null);
        return res.destroy();
      }
      let body = "";
      res.setEncoding("latin1");
      res.on("data", (chunk: string) => {
        body += chunk;
        if (body.length > MAX_PAGE) res.destroy();
      });
      res.on("error", () => resolve(null));
      res.on("close", () => resolve(res.complete && body.length <= MAX_PAGE ? body : null));
    });
    req.on("error", () => resolve(null));
  });
}

/** The value beside a heading in one of the router's tables */
function cell(html: string, heading: string): string | null {
  const start = html.indexOf(`>${heading}</th>`);
  if (start < 0) return null;
  const from = html.indexOf("<td", start);
  const end = html.indexOf("</td>", from);
  // A heading with nothing beside it mustn't pick up the next one's value
  const next = html.indexOf("<th", start);
  if (from < 0 || end < 0 || (next >= 0 && next < from)) return null;
  return html.slice(html.indexOf(">", from) + 1, end).trim();
}

export function parseModel(html: string): string | null {
  const model = cell(html, "Model Number");
  return model && /^BGW320-\d{1,4}$/.test(model) ? model : null;
}

/** How each connected device is linked, by MAC address. Null if the page isn't the list this knows how to read. */
export function parseDeviceList(html: string): Map<string, DeviceLink> | null {
  const links = new Map<string, DeviceLink>();
  let understood = false;
  for (const part of html.split(/(?=>MAC Address<\/th>)/).slice(1)) {
    const mac = cell(part, "MAC Address")?.toLowerCase();
    const status = cell(part, "Status");
    // The Wi-Fi name comes last and can be anything, so it's cut off before looking for the rest
    const connection = cell(part, "Connection Type")?.split(/Type:|Name:/)[0]!.replace(/^<pre[^>]*>/, "");
    if (!mac || !/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(mac) || !connection) continue;
    const type = connection.startsWith("Wi-Fi") ? "wifi" : connection.startsWith("Ethernet") || /^\S+ Ethernet/.test(connection) ? "ethernet" : null;
    if (!type || (status !== "on" && status !== "off")) continue;
    understood = true;
    if (status === "off") continue; // it remembers hundreds of devices that have left
    const bars = /alt="Wi-Fi ([0-5]) bars?"/.exec(connection)?.[1];
    links.set(mac, {
      type,
      band: type === "wifi" ? (/\b(2\.4|5|6) GHz/.exec(connection)?.[0] ?? null) : null,
      bars: type === "wifi" && bars !== undefined ? Number(bars) : null,
    });
  }
  return understood ? links : null;
}

export interface RouterDetails {
  model: string;
  /** Null if the router is a known model but its list couldn't be read */
  links: Map<string, DeviceLink> | null;
  readAt: string;
}

/** What a known router says about its devices, or null if this isn't one. The list takes about 15 seconds. */
export async function readRouterDetails(gateway: string, { port = 80, listTimeoutMs = 45_000 } = {}): Promise<RouterDetails | null> {
  const info = await readPage(gateway, "/cgi-bin/sysinfo.ha", 6000, port);
  const model = info && parseModel(info);
  if (!model) return null;
  const list = await readPage(gateway, "/cgi-bin/devices.ha", listTimeoutMs, port);
  return { model, links: list === null ? null : parseDeviceList(list), readAt: new Date().toISOString() };
}
