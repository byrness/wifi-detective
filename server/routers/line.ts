import type { LineCheck, UsageReading } from "../../shared/types.ts";
import { localNetwork } from "../scanner/network.ts";
import { run } from "../net/command.ts";
import type { LineReading, RouterAdapter } from "./adapter.ts";
import { routerClient } from "../net/router-client.ts";
import { ADAPTERS } from "./index.ts";

/** The slowdown check waits for this, before and after it times replies, so it can't take long */
const LIMIT_MS = 6000;

interface Options {
  port?: number;
  limitMs?: number;
  adapters?: RouterAdapter[];
  /** Finds the router past the first one */
  next?: () => Promise<string | null>;
}

/**
 * Starts watching the line to the provider, if a router here can say how it's doing. That's this network's own router,
 * or when it plugs into another router in the home, that one. The function it returns reads the line again and
 * compares. Neither ever throws.
 */
export async function watchLine(gateway: string | null, options: Options = {}): Promise<() => Promise<LineCheck | null>> {
  const { port = 80, limitMs = LIMIT_MS, adapters = ADAPTERS, next = secondRouter } = options;
  const able = adapters.filter((a) => a.line);
  const started = AbortSignal.timeout(limitMs);

  const look = async (ip: string) => {
    const router = routerClient(ip, port, started);
    for (const adapter of able) {
      const model = await adapter.detect(router).catch(() => null);
      if (model) return { ip, model: model.slice(0, 60), line: adapter.line!, before: await adapter.line!.read(router).catch(() => null) };
    }
    return null;
  };
  const find = async () => {
    if (!gateway) return null;
    // Both at once, but this network's own router comes first if it can say
    const past = next().then((ip) => (ip && ip !== gateway ? look(ip) : null)).catch(() => null);
    return (await look(gateway)) ?? past;
  };
  const found = await inTime(find(), started);

  return async () => {
    if (!found) return null;
    const { ip, model, line, before } = found;
    const signal = AbortSignal.timeout(limitMs);
    const after = await inTime(line.read(routerClient(ip, port, signal)), signal);
    return { provider: line.provider, router: model, up: after?.up ?? null, newErrors: newErrors(before, after), ...(after?.ports?.length && { ports: after.ports }) };
  };
}

/**
 * Reads how much data the home has used from a router that counts it: this network's own, or one it plugs into. The
 * second is only looked for when the first can't say, because this runs on a timer. Never throws.
 */
export async function readUsage(gateway: string | null, options: Options = {}): Promise<UsageReading | null> {
  const { port = 80, limitMs = LIMIT_MS, adapters = ADAPTERS, next = secondRouter } = options;
  if (!gateway) return null;
  const look = async (ip: string): Promise<UsageReading | null> => {
    const signal = AbortSignal.timeout(limitMs);
    const router = routerClient(ip, port, signal);
    const read = async () => {
      for (const { detect, line } of adapters.filter((a) => a.line?.readTraffic)) {
        const model = await detect(router).catch(() => null);
        const traffic = model && (await line!.readTraffic!(router));
        if (!traffic) continue;
        const { received, sent, uptimeSeconds } = traffic;
        const now = Date.now();
        return { at: new Date(now).toISOString(), router: model.slice(0, 60), startedAt: uptimeSeconds === null ? null : new Date(now - uptimeSeconds * 1000).toISOString(), received, sent };
      }
      return null;
    };
    return inTime(read(), signal);
  };
  const own = await look(gateway);
  if (own) return own;
  const past = await next().catch(() => null);
  return past && past !== gateway ? look(past) : null;
}

/** The totals go back to when the router last started, so only the rise counts. They drop if it restarts or they're cleared. */
function newErrors(before: LineReading | null, after: LineReading | null): number | null {
  if (before?.errors == null || after?.errors == null || after.errors < before.errors) return null;
  return after.errors - before.errors;
}

const inTime = <T>(work: Promise<T | null>, signal: AbortSignal): Promise<T | null> =>
  Promise.race([work.catch(() => null), new Promise<null>((resolve) => (signal.aborted ? resolve(null) : signal.addEventListener("abort", () => resolve(null), { once: true })))]);

/** Only used to look one step past this network's router */
const OUTSIDE = "1.1.1.1";

/**
 * The router this network's own router plugs into, if there is one. The message that finds it goes no further than that.
 * A VPN can carry some or all of this Mac's traffic to another home or an office, whose routers aren't ours to ask, so
 * both that message and the address it finds have to go straight out over Wi-Fi or a cable.
 */
export async function secondRouter(): Promise<string | null> {
  const { interface: iface, gateway } = await localNetwork();
  if (!gateway || !/^en\d+$/.test(iface)) return null;
  const direct = async (ip: string) => /interface:\s+(\S+)/.exec(await run("route", ["-n", "get", ip]).catch(() => ""))?.[1] === iface;
  if (!(await direct(OUTSIDE))) return null;
  const found = parseSecondRouter(await run("traceroute", ["-n", "-f", "2", "-m", "2", "-q", "1", "-w", "1", OUTSIDE], 3000).catch(() => ""));
  return found && (await direct(found)) ? found : null;
}

/** Only 192.168 addresses. Providers use the other private ranges for their own equipment, which isn't ours to ask. */
export function parseSecondRouter(out: string): string | null {
  return /^\s*2\s+(192\.168\.\d{1,3}\.\d{1,3})\s/m.exec(out)?.[1] ?? null;
}
