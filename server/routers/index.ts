import type { DeviceLink, RouterNote } from "../../shared/types.ts";
import type { RouterAdapter } from "./adapter.ts";
import { attBgw320 } from "./att-bgw320.ts";
import { routerClient } from "./client.ts";
import { tplinkDeco } from "./tplink-deco.ts";

/** Every supported router. The first adapter to recognize the router is the one used. */
export const ADAPTERS: RouterAdapter[] = [attBgw320, tplinkDeco];

/** However many adapters there are, reading a router never holds a scan up for longer than this. */
const LIMIT_MS = 60_000;

export interface RouterDetails {
  model: string;
  /** Null if the list couldn't be read, or the router has none to read */
  links: Map<string, DeviceLink> | null;
  /** Whether the scan should estimate connections itself */
  estimate: boolean;
  note?: RouterNote;
  readAt: string;
}

/** What the router says about its devices, or null if no adapter supports it. Never throws, so it can't stop a scan. */
export async function readRouter(ip: string, { port = 80, limitMs = LIMIT_MS, adapters = ADAPTERS } = {}): Promise<RouterDetails | null> {
  const deadline = AbortSignal.timeout(limitMs);
  const client = routerClient(ip, port, deadline);
  const attempt = <T>(run: () => Promise<T | null>): Promise<T | null> =>
    deadline.aborted
      ? Promise.resolve(null)
      : Promise.race([
          Promise.resolve().then(run).catch(() => null),
          new Promise<null>((resolve) => deadline.addEventListener("abort", () => resolve(null), { once: true })),
        ]);

  for (const adapter of adapters) {
    const { readDevices } = adapter;
    if (!readDevices && !adapter.estimate) continue;
    const model = await attempt(() => adapter.detect(client));
    if (!model) continue;
    const links = readDevices ? await attempt(() => readDevices.call(adapter, client)) : null;
    return { model: model.slice(0, 60), links: links && tidy(links), estimate: !readDevices, note: adapter.note, readAt: new Date().toISOString() };
  }
  return null;
}

/** Scans use lowercase MAC addresses. Anything else an adapter returns as one is dropped. */
const tidy = (links: Map<string, DeviceLink>) =>
  new Map([...links].map(([mac, link]) => [mac.toLowerCase(), link] as const).filter(([mac]) => /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(mac)));
