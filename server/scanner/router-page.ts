import dns from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import type { OpenPort } from "../../shared/types.ts";

const TIMEOUT_MS = 4000;

type Lookup = (host: string) => Promise<string[]>;
const systemLookup: Lookup = async (host) => (await dns.lookup(host, { all: true, family: 4 })).map((a) => a.address);

/**
 * Some routers send you from their address to a name that only they can look up, such as Meraki's
 * "….devices.meraki.direct". A Mac that uses encrypted DNS never asks the router, so that page can't be opened. This
 * finds the same page at the router's own address. Null if the ordinary link works, or there's no such page. Never throws.
 */
export async function readRouterPage(ip: string, openPorts: OpenPort[], lookup: Lookup = systemLookup, ports = { http: 80, https: 443 }): Promise<string | null> {
  try {
    const open = (port: number) => openPorts.some((p) => p.port === port && p.ipv6 !== "only");
    // The same choice as the link in shared/router.ts
    const start = open(ports.https) ? `https://${ip}:${ports.https}/` : open(ports.http) ? `http://${ip}:${ports.http}/` : null;
    if (!start) return null;
    const { location } = await ask(start);
    if (!location) return null;
    const page = new URL(location, start);
    if (!/^https?:$/.test(page.protocol) || page.hostname === ip) return null;
    if ((await withTimeout(lookup(page.hostname)).catch((): string[] => [])).includes(ip)) return null;

    // It may have sent us to a website instead, so make sure the router has this page itself
    const name = page.hostname;
    page.hostname = ip;
    page.username = page.password = "";
    const { status } = await ask(page.href, name);
    return (status >= 200 && status < 300) || status === 401 ? page.href : null;
  } catch {
    return null;
  }
}

/**
 * Only looks at how the router answers. Over HTTPS its certificate has to be valid for `name`, so a router that made its
 * own keeps the ordinary link.
 */
function ask(url: string, name?: string): Promise<{ status: number; location?: string }> {
  return new Promise((resolve, reject) => {
    const options = { agent: false as const, signal: AbortSignal.timeout(TIMEOUT_MS) };
    const answered = (res: http.IncomingMessage) => {
      const status = res.statusCode ?? 0;
      resolve({ status, location: status >= 300 && status < 400 ? res.headers.location : undefined });
      res.destroy();
    };
    const req = url.startsWith("https:") ? https.get(url, { ...options, servername: name }, answered) : http.get(url, options, answered);
    req.on("error", reject);
  });
}

function withTimeout<T>(promise: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout;
  const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error("Timed out")), TIMEOUT_MS)));
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}
