import http from "node:http";
import { within } from "./within.ts";

const MAX_PAGE = 3_000_000;
const DEFAULT_TIMEOUT_MS = 6000;

/**
 * An adapter's only way to reach the network. It can read pages from the router being scanned and nothing else: it
 * doesn't follow redirects to other places or send data. Signing in is separate, in session.ts.
 */
export interface RouterClient {
  /**
   * The text of a page, such as "/status.html", or null if the router didn't send all of it in time. Never throws.
   * Pages are only fetched once per scan, so asking again costs nothing.
   */
  get(path: string, options?: { timeoutMs?: number }): Promise<string | null>;
}

/** Every request stops at the deadline, however long an adapter asks for. */
export function routerClient(ip: string, port: number, deadline: AbortSignal): RouterClient {
  const pages = new Map<string, Promise<string | null>>();
  return {
    get(path, { timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
      let page = pages.get(path);
      if (!page) pages.set(path, (page = fetchPage(ip, port, path, within(deadline, timeoutMs)).catch(() => null)));
      return page;
    },
  };
}

async function fetchPage(ip: string, port: number, path: string, signal: AbortSignal): Promise<string | null> {
  if (!path.startsWith("/")) throw new Error("A page's path starts with /");
  return new Promise((resolve, reject) => {
    // Not HTTPS: routers' certificates can't be checked, so on a home network it would be no safer
    const req = http.get({ host: ip, port, path, agent: false, signal }, (res) => {
      if (res.statusCode !== 200) {
        resolve(null);
        return res.destroy();
      }
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => {
        body += chunk;
        if (body.length > MAX_PAGE) res.destroy();
      });
      res.on("error", () => resolve(null));
      res.on("close", () => resolve(res.complete && body.length <= MAX_PAGE ? body : null));
    });
    req.on("error", reject);
  });
}
