import { mapLimit } from "./util.ts";
import { measureDelay } from "./health.ts";
import type { Delay, DeviceLink } from "../../shared/types.ts";

/** Enough to tell one stray lost reply from a pattern. Takes about 6 seconds, for 16 devices at a time. */
const PINGS = 20;
const AT_ONCE = 16;

/**
 * A rough idea of each device's connection from how it replies, for routers that don't share its signal. By IP address,
 * leaving out devices that can't be judged. Null if this Mac's own link to the router is too unsteady to judge any.
 */
export async function estimateLinks(ips: string[], gateway: string, measure = (ip: string) => measureDelay(ip, PINGS)): Promise<Map<string, DeviceLink> | null> {
  const replies = new Map<string, Delay>();
  await mapLimit([gateway, ...ips.filter((ip) => ip !== gateway)], AT_ONCE, async (ip) => void replies.set(ip, await measure(ip)));
  // Every reply crosses this Mac's link first, so losses there would be blamed on the devices
  if (replies.get(gateway)!.lostPct >= 10) return null;
  replies.delete(gateway);
  return new Map([...replies].flatMap(([ip, delay]) => {
    const link = judge(delay);
    return link ? [[ip, link] as const] : [];
  }));
}

/** Lost replies are what make a connection weak. Slow ones only make it fair, since devices that nap reply slowly too. */
export function judge({ ms, lostPct }: Delay): DeviceLink | null {
  // Mostly silent: it could be asleep, or ignore pings, so there's nothing fair to say
  if (ms === null || lostPct > 70) return null;
  return {
    type: null,
    band: null,
    strength: lostPct >= 20 ? "weak" : lostPct >= 10 || ms > 100 ? "fair" : "strong",
    reading: lostPct > 0 ? `${lostPct}% of replies lost` : `replies in ${ms < 1 ? "under 1" : Math.round(ms)} ms`,
    estimated: true,
  };
}
