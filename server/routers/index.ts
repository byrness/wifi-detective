import type { DeviceLink, RouterNote } from "../../shared/types.ts";
import type { RouterAdapter, RouterLogin } from "./adapter.ts";
import { asus } from "./asus.ts";
import { attBgw320 } from "./att-bgw320.ts";
import { routerClient, type NamedOverrides } from "../net/router-client.ts";
import { merakiMx } from "./meraki-mx.ts";
import { SignInError, withSession, type SigningIn } from "./session.ts";
import { tplinkDeco } from "./tplink-deco.ts";

/** Every supported router. The first adapter to recognize the router is the one used. */
export const ADAPTERS: RouterAdapter[] = [attBgw320, tplinkDeco, asus, merakiMx];

/** The adapter that can sign in to this model, if there is one. */
export const signInAdapter = (model: string | null): SigningIn | null =>
  ADAPTERS.find((a): a is SigningIn => !!model && !!a.signIn?.models.test(model)) ?? null;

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

/** A saved password for this router, unlocked only once an adapter needs it. */
export interface LoginSource {
  open(): Promise<{ login: RouterLogin; fingerprint: string } | null>;
  /** Called when it shouldn't be used again until the person signs in again */
  stop(problem: string): void;
}

interface ReadOptions {
  port?: number;
  securePort?: number;
  named?: NamedOverrides;
  limitMs?: number;
  adapters?: RouterAdapter[];
  logins?: LoginSource;
}

/** What the router says about its devices, or null if no adapter supports it. Never throws, so it can't stop a scan. */
export async function readRouter(ip: string, { port = 80, securePort, named, limitMs = LIMIT_MS, adapters = ADAPTERS, logins }: ReadOptions = {}): Promise<RouterDetails | null> {
  const deadline = AbortSignal.timeout(limitMs);
  const client = routerClient(ip, port, deadline, named);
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
    const about = { model: model.slice(0, 60), readAt: new Date().toISOString() };
    if (!readDevices) return { ...about, links: null, estimate: true, note: adapter.note };
    const { signIn } = adapter;
    if (!signIn) {
      const links = await attempt(() => readDevices.call(adapter, client));
      return { ...about, links: links && tidy(links), estimate: false, note: adapter.note };
    }

    let problem: string | null = null;
    const links = await attempt(async () => {
      try {
        const saved = logins && (await logins.open());
        if (!saved) return null;
        problem = "The router’s list couldn’t be read.";
        const router = { ip, port: securePort ?? signIn.port, fingerprint: saved.fingerprint };
        return await withSession(adapter as SigningIn, router, saved.login, deadline, (signedIn) => readDevices.call(adapter, signedIn));
      } catch (e) {
        problem = e instanceof SignInError ? e.message : "macOS didn’t unlock the saved router password.";
        if (e instanceof SignInError && e.final) logins!.stop(problem);
        return null;
      }
    });
    if (links) return { ...about, links: tidy(links), estimate: false };
    const note: RouterNote | undefined = problem ? { tone: "warning", text: `${problem} These are estimates instead, based on how reliably devices reply to this Mac.` } : adapter.note;
    return { ...about, links: null, estimate: !!adapter.estimate, note };
  }
  return null;
}

/** Scans use lowercase MAC addresses. Anything else an adapter returns as one is dropped. */
const tidy = (links: Map<string, DeviceLink>) =>
  new Map([...links].map(([mac, link]) => [mac.toLowerCase(), link] as const).filter(([mac]) => /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(mac)));
