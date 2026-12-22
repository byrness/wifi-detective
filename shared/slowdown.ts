import type { ConnectionCheck, Delay, Delays } from "./types.ts";

/**
 * Where a slow connection is likely being held up. Replies from the router only cross the Wi-Fi (or cable); replies
 * from the internet cross that and everything past it, so the difference is the part past the router.
 */
export interface Answer {
  tone: "good" | "bad" | "unknown";
  title: string;
  text: string;
}

const SLOW_ROUTER_MS = 25; // usually under 10
const SLOW_BEYOND_MS = 100; // usually 10 to 50. Mobile and satellite connections can be this slow normally
const BUSY_RISE_MS = 80; // enough to notice in calls and games
const LOST_PCT = 10; // one lost reply in a batch is chance; more isn't

const lossy = (d: Delay) => d.lostPct >= LOST_PCT;

/**
 * The part up to the router. Internet replies cross it too, so it can't be slower or lose more than they do. When the
 * router's own replies are worse than that, it's only putting them last, as many do when busy.
 */
const upToRouter = (router: Delay, internet: Delay): Delay => ({ ms: Math.min(router.ms!, internet.ms ?? Infinity), lostPct: Math.min(router.lostPct, internet.lostPct) });
const beyond = (near: Delay, internet: Delay) => internet.ms! - near.ms!;

/** Which part got slower, or started losing replies, during a speed test. Null if neither did. Only for connections that are fine when quiet. */
function whenBusy(quiet: Delays, busy: Delays): "link" | "beyond" | "unknown" | null {
  const { router, internet } = busy;
  if (internet.ms !== null && !lossy(internet) && internet.ms - quiet.internet.ms! <= BUSY_RISE_MS) return null;
  if (quiet.router?.ms == null || router?.ms == null) return "unknown";
  const near = upToRouter(quiet.router, quiet.internet);
  const nearBusy = upToRouter(router, internet);
  const nearRise = nearBusy.ms! - near.ms!;
  if (lossy(nearBusy) || nearRise > BUSY_RISE_MS) return "link";
  if (internet.ms === null || lossy(internet)) return "beyond";
  return nearRise >= beyond(nearBusy, internet) - beyond(near, quiet.internet) ? "link" : "beyond";
}

const BUSY_UNKNOWN: Answer = {
  tone: "unknown",
  title: "It slows down when it’s busy, but couldn’t tell where",
  text: "It’s fine when quiet, but replies from the internet slowed a lot or got lost during the speed test. Your router didn’t reply enough to tell which side of it the problem is on.",
};

export function findSlowdown({ quiet, busy, signalDbm }: Pick<ConnectionCheck, "quiet" | "busy" | "signalDbm">): Answer {
  const { router, internet } = quiet;
  const wifi = signalDbm !== null;
  const link = wifi ? "Wi-Fi" : "connection to the router";
  const fixLink = wifi
    ? "Move closer to the router and check again. If that helps, distance or interference is the cause, and an access point could fix it."
    : "Try another cable or another port on the router, then check again.";

  if (internet.ms === null) {
    // A speed test only finishes with a working connection, so this network must be blocking the messages
    if (busy) return { tone: "unknown", title: "Couldn’t tell on this network", text: "It doesn’t let through the messages this check times, although the internet is working." };
    if (router?.ms == null)
      return { tone: "unknown", title: "Nothing replied", text: "Neither your router nor the internet replied. If websites load, this network blocks the messages this check times. If they don’t, try restarting your router." };
    return {
      tone: "bad",
      title: "The internet isn’t replying",
      text: `Your router replied, so your ${link} is working. If websites don’t load either, the router has lost its connection or your provider has a problem. Restart the router, then contact your provider if that doesn’t help. If they do load, this network blocks the messages this check times.`,
    };
  }

  if (router?.ms == null) {
    if (internet.ms < SLOW_BEYOND_MS && !lossy(internet) && busy && whenBusy(quiet, busy)) return BUSY_UNKNOWN;
    if (internet.ms < SLOW_BEYOND_MS && !lossy(internet))
      return { tone: "good", title: "Your connection is replying quickly", text: "Your router didn’t reply itself, which some don’t, but replies from the internet are quick and they pass through it." };
    return { tone: "unknown", title: "It’s slow, but couldn’t tell where", text: "Replies from the internet are slow or getting lost, but your router didn’t reply, so there’s nothing to compare. Some routers never do, and a VPN can hide them." };
  }

  const near = upToRouter(router, internet);
  if (near.ms! > SLOW_ROUTER_MS || lossy(near))
    return { tone: "bad", title: `Likely your ${link}`, text: `Replies from your own router are ${lossy(near) ? "getting lost" : "slow"}, before anything reaches the internet. ${fixLink}` };

  if (beyond(near, internet) > SLOW_BEYOND_MS || lossy(internet))
    return {
      tone: "bad",
      title: "Likely past your router",
      text: `Your ${link} is fine, but replies from the internet are ${lossy(internet) ? "getting lost" : "slow"}. That’s usually your internet provider, and sometimes the router itself. Restart the router and check again. If it’s still slow, contact your provider. Mobile and satellite connections can be this slow normally.`,
    };

  if (busy) {
    const change = whenBusy(quiet, busy);
    if (change === "unknown") return BUSY_UNKNOWN;
    if (change === "link")
      return { tone: "bad", title: `Likely your ${link}, when it’s busy`, text: `It’s fine when quiet, but replies slowed a lot or got lost before leaving your home during the speed test. ${wifi ? "Some slowing is normal when Wi-Fi is full. If calls or games stutter during big downloads, move closer to the router, use its 5 GHz or 6 GHz band, or connect by cable." : fixLink}` };
    if (change === "beyond")
      return {
        tone: "bad",
        title: "Likely past your router, when it’s busy",
        text: "It’s fine when quiet, but the line to your provider clogs up when it’s full, so calls and games can stutter during big downloads. If your router has a setting called QoS or SQM, turning it on can help.",
      };
  }

  return {
    tone: "good",
    title: "No slowdown found",
    text: `Your router and the internet both reply quickly${busy ? ", even when the connection is busy" : ""}. If one website or app is slow, the cause is probably there. If speeds are lower than you pay for, run a speed test with your Mac connected by cable before contacting your provider.`,
  };
}
