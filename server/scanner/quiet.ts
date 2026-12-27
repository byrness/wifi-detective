import { run } from "../net/command.ts";
import { normalizeMac } from "./util.ts";

/** Long enough apart to catch a device between naps */
const TRIES = 3;
const PAUSE_MS = 2000;

const UNITS = { d: 86_400, h: 3600, m: 60, s: 1 };
/** "2m37s" -> 157. Null if it isn't a time. */
function seconds(s: string): number | null {
  if (!/^(\d+[dhms])+$/.test(s)) return null;
  return [...s.matchAll(/(\d+)([dhms])/g)].reduce((sum, [, n, unit]) => sum + Number(n) * UNITS[unit as keyof typeof UNITS], 0);
}

export interface LastReply {
  mac: string;
  /** Seconds since the device last answered. Null if that was too long ago for macOS to rely on */
  ago: number | null;
}

/**
 * Reads `arp -anl`, by IP address. macOS gives each entry a lifetime, and counts it down twice: from when it last sent
 * something to the device, and from when the device last answered. Just after sending something, the difference is how
 * long ago it answered. Null if this version of macOS doesn't show them.
 */
export function parseLastReplies(out: string, iface: string): Map<string, LastReply> | null {
  const [head, ...lines] = out.split("\n");
  if (!/Expire\(O\)\s+Expire\(I\)/.test(head!)) return null;
  const replies = new Map<string, LastReply>();
  for (const line of lines) {
    const [ip, mac, sent, answered, netif] = line.trim().split(/\s+/);
    if (netif !== iface || !/^([0-9a-f]{1,2}:){5}[0-9a-f]{1,2}$/i.test(mac!)) continue;
    const [s, a] = [seconds(sent!), seconds(answered!)];
    // Anything unexpected, such as "(none)", says nothing against the device
    replies.set(ip!, { mac: normalizeMac(mac!), ago: answered === "expired" ? null : s === null || a === null ? 0 : Math.max(0, s - a) });
  }
  return replies;
}

export interface Suspect {
  mac: string;
  ips: string[];
  /** It usually answers pings, so silence means something */
  answersPings: boolean;
}

/**
 * Which of these devices give no sign of being there. macOS remembers a device for minutes after it's gone, so being
 * in the ARP table isn't enough. Plenty of devices ignore pings, but all of them must answer ARP, which macOS asks
 * again when its entry runs out. If it hasn't run out, one that ignores pings gets the benefit of the doubt.
 * `started` is when the scan began.
 */
export async function findQuiet(
  suspects: Suspect[],
  started: number,
  ping: (ips: string[]) => Promise<Map<string, number>>,
  lastReplies: () => Promise<Map<string, LastReply> | null>,
  pauseMs = PAUSE_MS,
): Promise<Set<string>> {
  let quiet = suspects;
  for (let i = 0; i < TRIES && quiet.length; i++) {
    if (i) await new Promise((r) => setTimeout(r, pauseMs));
    const answered = await ping(quiet.flatMap((d) => d.ips));
    const replies = await lastReplies();
    if (!replies) return new Set(); // can't tell, so don't guess
    const scanning = (Date.now() - started) / 1000;
    quiet = quiet.filter(
      (d) =>
        !d.ips.some((ip) => {
          if (answered.has(ip)) return true;
          const r = replies.get(ip);
          return r?.mac === d.mac && r.ago !== null && (r.ago <= scanning || !d.answersPings);
        }),
    );
  }
  return new Set(quiet.map((d) => d.mac));
}

export async function readLastReplies(iface: string): Promise<Map<string, LastReply> | null> {
  const arp = await run("arp", ["-anl"]);
  return arp.ok ? parseLastReplies(arp.text, iface) : null;
}
