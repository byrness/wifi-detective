import { LocalNetworkBlockedError, localNetworkBlocked } from "./access.ts";
import { pingSweep, readArpTable, type ArpEntry } from "./discovery.ts";
import { hostsToScan, type LocalNetwork } from "./network.ts";
import { readLastReplies, type LastReply } from "./quiet.ts";
import type { PresenceCheck } from "../store/visits.ts";

export interface Replies {
  /** When the check started */
  at: number;
  /** When its replies were read */
  readAt: number;
  arp: ArpEntry[];
  /** Addresses that answered a ping */
  pinged: Set<string>;
  /** When each address last answered anything. Null if this version of macOS doesn't say */
  last: Map<string, LastReply> | null;
}

/**
 * Decides which devices are here. macOS lists a device for minutes after it's gone, so being listed isn't enough: it
 * has to have answered since `previousAt`, the check before. One that never answers pings may simply not have been
 * asked again, so nothing is decided about it until macOS's entry for it runs out.
 */
export function whoAnswered({ at, readAt, arp, pinged, last }: Replies, answersPings: Set<string>, previousAt: number): PresenceCheck {
  const heard = new Map<string, number>();
  const unsure = new Set<string>();
  for (const { ip, mac } of arp) {
    if (pinged.has(ip)) {
      heard.set(mac, at);
      continue;
    }
    const reply = last?.get(ip);
    if (last && (reply?.mac !== mac || reply.ago === null)) continue;
    const heardAt = reply ? readAt - reply.ago! * 1000 : 0;
    // Only as far back as the last check, or this one if that was long ago
    if (heardAt >= Math.max(previousAt, at - 5 * 60_000)) heard.set(mac, Math.max(heard.get(mac) ?? 0, heardAt));
    else if (!answersPings.has(mac)) unsure.add(mac);
  }
  for (const mac of heard.keys()) unsure.delete(mac);
  return { at, heard, unsure };
}

/**
 * A quick look at who's on the network: a ping to each address, without checking ports or names. Throws when it can't
 * tell, because silence from a network it couldn't reach would look like everyone leaving.
 */
export async function lookAround(net: LocalNetwork, answersPings: Set<string>, previousAt: number): Promise<PresenceCheck> {
  const at = Date.now();
  const pinged = new Set((await pingSweep(hostsToScan(net), () => {})).keys());
  const [arp, last] = await Promise.all([readArpTable(net.interface), readLastReplies(net.interface)]);
  const others = arp.filter((e) => e.ip !== net.ip && e.ip !== net.gateway);
  if (!others.some((e) => pinged.has(e.ip)) && (await localNetworkBlocked(others.map((e) => e.ip)))) throw new LocalNetworkBlockedError();
  const check = whoAnswered({ at, readAt: Date.now(), arp: arp.filter((e) => e.ip !== net.ip), pinged, last }, answersPings, previousAt);
  if (!check.heard.size) throw new Error("Nothing on the network answered");
  // They're always here
  const router = arp.find((e) => e.ip === net.gateway)?.mac;
  for (const mac of [router, net.mac]) {
    if (!mac) continue;
    check.heard.delete(mac);
    check.unsure.delete(mac);
  }
  return check;
}
