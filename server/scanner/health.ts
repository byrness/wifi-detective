import { finishedText, run } from "../net/command.ts";
import type { Delay, Delays, SpeedResult } from "../../shared/types.ts";

/**
 * How well the connection works, as opposed to how safe it is. Nothing here affects findings or the score.
 */

// Asks macOS directly. system_profiler gives the same number, but takes seconds because it also looks for nearby
// networks. Unlike the network's name, signal strength needs no Location access.
const SIGNAL_SCRIPT = `
ObjC.import("CoreWLAN");
function run([name]) {
  const wifi = $.CWWiFiClient.sharedWiFiClient.interfaceWithName(name);
  return wifi.isNil() ? "" : String(wifi.rssiValue);
}`;

/** This Mac's Wi-Fi signal in dBm. Null when that interface isn't Wi-Fi or isn't connected. */
export async function readSignal(iface: string): Promise<number | null> {
  const signal = await run("osascript", ["-l", "JavaScript", "-e", SIGNAL_SCRIPT, iface]);
  return signal.ok ? parseSignal(signal.text) : null;
}

/** macOS answers 0 when Wi-Fi is off or not connected. */
export function parseSignal(out: string): number | null {
  const dbm = Number(out.trim());
  return dbm < 0 ? dbm : null;
}

/** Runs the speed test that comes with macOS, which uses Apple's servers. Takes about 20 seconds. */
export async function runSpeedTest(): Promise<SpeedResult> {
  return parseSpeedTest(finishedText(await run("networkQuality", ["-c"], 90_000)) ?? "");
}

/** Throws unless both directions were measured, so a failed test is never saved as a slow one. */
export function parseSpeedTest(out: string): SpeedResult {
  let r: Record<string, unknown> = {};
  try {
    r = (JSON.parse(out) as Record<string, unknown> | null) ?? {};
  } catch {
    /* reported below */
  }
  const positive = (key: string) => (typeof r[key] === "number" && r[key] > 0 ? r[key] : null);
  const [down, up] = [positive("dl_throughput"), positive("ul_throughput")];
  if (!down || !up) throw new Error("The speed test didn’t finish. Check that you’re connected to the internet, then try again.");
  const perMinute = positive("responsiveness"); // round trips a minute while the connection is busy
  const bytes = (positive("dl_bytes_transferred") ?? 0) + (positive("ul_bytes_transferred") ?? 0);
  return {
    downMbps: down / 1e6,
    upMbps: up / 1e6,
    idleMs: positive("base_rtt"),
    busyMs: perMinute && 60_000 / perMinute,
    bytesUsed: bytes || null,
  };
}

const PINGS = 24;
/** Cloudflare's public server, then Google's in case the first is blocked. Addresses, so a DNS problem doesn't get in the way. */
const OUTSIDE = ["1.1.1.1", "8.8.8.8"];

export async function measureDelay(ip: string, count = PINGS): Promise<Delay> {
  // ping ends with an error when nothing replies, which is an answer. Not running at all isn't
  const out = finishedText(await run("ping", ["-c", String(count), "-i", "0.3", "-W", "1000", ip], 20_000));
  if (out === null) throw new Error("Couldn’t time how quickly your connection replies. Try again in a moment.");
  return parsePings(out, count);
}

/** The middle reply time, so one stray slow reply doesn't change the answer. */
export function parsePings(out: string, sent: number): Delay {
  const times = [...out.matchAll(/ time=([\d.]+) ms(?! \(DUP)/g)].map((m) => Number(m[1])).sort((a, b) => a - b);
  const mid = times.length >> 1;
  const ms = !times.length ? null : times.length % 2 ? times[mid]! : (times[mid - 1]! + times[mid]!) / 2;
  return { ms: ms === null ? null : Math.round(ms * 10) / 10, lostPct: Math.round((Math.max(0, sent - times.length) / sent) * 100) };
}

/**
 * Times replies from the router and from the internet, at the same moment so they can be compared. Takes about 8 seconds,
 * or twice that if the first public server doesn't reply. Give the `server` it returns to a second check that has to be
 * compared with this one, or be done in time.
 */
export async function measureDelays(gateway: string | null, server?: string): Promise<{ delays: Delays; server: string }> {
  const first = server ?? OUTSIDE[0]!;
  const [router, internet] = await Promise.all([gateway ? measureDelay(gateway) : null, measureDelay(first)]);
  if (internet.ms !== null || server) return { delays: { router, internet }, server: first };
  return { delays: { router, internet: await measureDelay(OUTSIDE[1]!) }, server: OUTSIDE[1]! };
}
