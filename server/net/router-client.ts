import http from "node:http";
import https from "node:https";
import { within } from "./within.ts";

const MAX_PAGE = 3_000_000;
const DEFAULT_TIMEOUT_MS = 6000;

interface PageOptions {
  timeoutMs?: number;
}

/** Reads pages from the router being scanned. Never throws. */
export interface PageReader {
  /**
   * The text of a page, such as "/status.html", or null if the router didn't send all of it in time. Never throws.
   * Pages are only fetched once per scan, so asking again costs nothing.
   */
  get(path: string, options?: PageOptions): Promise<string | null>;
}

/**
 * An adapter's only way to reach the network. It can read pages from the router being scanned and nothing else: it
 * doesn't follow redirects to other places or send data. Signing in is separate, in session.ts.
 */
export interface RouterClient extends PageReader {
  /** Where a page sends browsers instead, or null if it doesn't. It isn't followed */
  redirect(path: string, options?: PageOptions): Promise<string | null>;
  /**
   * The same as get, over HTTPS, for a router whose certificate is for a name. It always connects to the router's own
   * address, whatever the name leads to, and the certificate has to be valid for that name.
   */
  getNamed(site: NamedSite, path: string, options?: PageOptions): Promise<string | null>;
}

export interface NamedSite {
  name: string;
  port: number;
}

/** Only for tests, whose stand-in router has its own port and certificate */
export interface NamedOverrides {
  port: number;
  ca: string | Buffer;
}

interface Reply {
  text: string | null;
  location: string | null;
}

/** Every request stops at the deadline, however long an adapter asks for. */
export function routerClient(ip: string, port: number, deadline: AbortSignal, named?: NamedOverrides): RouterClient {
  const replies = new Map<string, Promise<Reply>>();
  const once = (key: string, timeoutMs: number, fetch: (signal: AbortSignal) => Promise<Reply>) => {
    let reply = replies.get(key);
    if (!reply) replies.set(key, (reply = fetch(within(deadline, timeoutMs)).catch(() => ({ text: null, location: null }))));
    return reply;
  };
  // Not HTTPS: most routers' certificates can't be checked, so on a home network it would be no safer
  const plain = (path: string, { timeoutMs = DEFAULT_TIMEOUT_MS }: PageOptions = {}) =>
    once(path, timeoutMs, (signal) => fetchPage(path, (answered) => http.get({ host: ip, port, path, agent: false, signal }, answered)));
  return {
    get: async (path, options) => (await plain(path, options)).text,
    redirect: async (path, options) => (await plain(path, options)).location,
    getNamed: async (site, path, { timeoutMs = DEFAULT_TIMEOUT_MS } = {}) => {
      const host = `${site.name}:${site.port}`;
      const to = { host: ip, servername: site.name, port: named?.port ?? site.port, ca: named?.ca, headers: { Host: host } };
      return (await once(`https://${host}${path}`, timeoutMs, (signal) => fetchPage(path, (answered) => https.get({ ...to, path, agent: false, signal }, answered)))).text;
    },
  };
}

async function fetchPage(path: string, ask: (answered: (res: http.IncomingMessage) => void) => http.ClientRequest): Promise<Reply> {
  if (!path.startsWith("/")) throw new Error("A page's path starts with /");
  return new Promise((resolve, reject) => {
    const req = ask((res) => {
      const status = res.statusCode ?? 0;
      if (status !== 200) {
        resolve({ text: null, location: status >= 300 && status < 400 ? (res.headers.location ?? null) : null });
        return res.destroy();
      }
      let body = "";
      const done = (text: string | null) => resolve({ text, location: null });
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => {
        body += chunk;
        if (body.length > MAX_PAGE) res.destroy();
      });
      res.on("error", () => done(null));
      res.on("close", () => done(res.complete && body.length <= MAX_PAGE ? body : null));
    });
    req.on("error", reject);
  });
}
