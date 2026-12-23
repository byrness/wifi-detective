import { readText } from "./util.ts";
import type { PortForward } from "../../shared/types.ts";

/**
 * Asks the router which ports it forwards from the internet, using UPnP's own "list" request. Only ever reads: the
 * requests that add or remove a forward aren't used anywhere in the app.
 */

const MAX_ENTRIES = 200;
/** The router's way of saying the list ends here */
const END_OF_LIST = new Set(["713", "714"]);

const decode = (s: string) =>
  s.replace(/&(lt|gt|quot|apos|amp);/g, (_, e: string) => ({ lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" })[e]!);
const tag = (xml: string, name: string): string | null => {
  const m = xml.match(new RegExp(`<(?:[\\w-]+:)?${name}(?:\\s[^<>]*)?>([^<]*)</`));
  return m ? decode(m[1]!.trim()) : null;
};

/** Finds where the router takes port forwarding requests. Ignores any address that isn't the router's own. */
export function controlUrls(xml: string, location: string, router: string): { url: string; service: string }[] {
  const base = tag(xml, "URLBase") || location;
  const out: { url: string; service: string }[] = [];
  // Split up first: a pattern spanning both tags takes far too long on a page that never closes them
  for (const part of xml.split("<service>").slice(1)) {
    const end = part.indexOf("</service>");
    if (end < 0) break;
    const block = part.slice(0, end);
    const service = tag(block, "serviceType");
    const control = tag(block, "controlURL");
    if (!service || !control || !/^urn:[\w-]+:service:WAN(IP|PPP)Connection:\d+$/.test(service)) continue;
    try {
      const url = new URL(control, base);
      if (url.protocol === "http:" && url.hostname === router) out.push({ url: url.href, service });
    } catch {
      /* malformed address */
    }
  }
  return out;
}

type Reply = { entry: PortForward } | { error: string };

export function parseReply(xml: string): Reply | null {
  const error = tag(xml, "errorCode");
  if (error) return { error };
  const protocol = tag(xml, "NewProtocol")?.toUpperCase();
  const ip = tag(xml, "NewInternalClient");
  const externalPort = Number(tag(xml, "NewExternalPort"));
  const internalPort = Number(tag(xml, "NewInternalPort"));
  if ((protocol !== "TCP" && protocol !== "UDP") || !ip || !Number.isInteger(externalPort) || !Number.isInteger(internalPort)) return null;
  return {
    entry: { protocol, externalPort, ip, internalPort, enabled: tag(xml, "NewEnabled") !== "0", description: (tag(xml, "NewPortMappingDescription") ?? "").slice(0, 80) },
  };
}

/** Reads entries until the router says there are no more. Null if it stops any other way, since the list may be incomplete. */
export async function readList(ask: (index: number) => Promise<string>): Promise<PortForward[] | null> {
  const out = new Map<string, PortForward>();
  for (let i = 0; i < MAX_ENTRIES; i++) {
    const reply = await ask(i).then(parseReply, () => null);
    if (!reply) return null;
    if ("error" in reply) {
      // Some routers end the list with a different error, but one straight away means they refused
      return i > 0 || END_OF_LIST.has(reply.error) ? [...out.values()] : null;
    }
    const e = reply.entry;
    const key = `${e.protocol}:${e.externalPort}:${e.ip}`;
    if (out.has(key)) break; // a router that ignores the index repeats itself forever
    out.set(key, e);
  }
  return [...out.values()];
}

const request = (service: string, index: number) =>
  `<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body><u:GetGenericPortMappingEntry xmlns:u="${service}"><NewPortMappingIndex>${index}</NewPortMappingIndex></u:GetGenericPortMappingEntry></s:Body></s:Envelope>`;

/** The router's forwards, or null if it doesn't share them. `locations` are the description addresses it announced. */
export async function readPortForwards(router: string, locations: string[]): Promise<PortForward[] | null> {
  let found: PortForward[] | null = null;
  const tried = new Set<string>();
  for (const location of locations) {
    const xml = await fetch(location, { signal: AbortSignal.timeout(3000), redirect: "error" })
      .then((r) => readText(r))
      .catch(() => "");
    for (const { url, service } of controlUrls(xml, location, router)) {
      if (tried.has(url + service)) continue;
      tried.add(url + service);
      const list = await readList(async (i) => {
        const res = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": 'text/xml; charset="utf-8"', SOAPAction: `"${service}#GetGenericPortMappingEntry"` },
          body: request(service, i),
          signal: AbortSignal.timeout(3000),
          redirect: "error",
        });
        return readText(res); // errors arrive as status 500 with the reason in the body
      });
      if (list?.length) return list;
      found ??= list;
    }
  }
  return found;
}
