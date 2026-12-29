import type { Movement } from "./store/visits.ts";
import type { AutoScanHours, Finding, PresenceMinutes, SignalMinutes, UsageMinutes } from "../shared/types.ts";

const HOUR = 3_600_000;
/** After an automatic scan that failed, wait this long before trying again */
const RETRY = HOUR / 2;

/** Whether a network's next automatic scan is due. `attemptedAt` is when one last started, whether or not it worked. */
export function scanDue({ hours, scannedAt, attemptedAt, now }: { hours: AutoScanHours; scannedAt: number; attemptedAt: number; now: number }): boolean {
  // An hourly check that runs once a minute would otherwise slip a minute later each time
  return hours > 0 && now - scannedAt >= hours * HOUR - 30_000 && now - attemptedAt >= RETRY;
}

/** Whether it's time to check the Wi-Fi signal again. `checkedAt` is 0 before the first check. */
export const signalDue = ({ minutes, checkedAt, now }: { minutes: SignalMinutes; checkedAt: number; now: number }): boolean =>
  minutes > 0 && now - checkedAt >= minutes * 60_000 - 30_000; // as above, so it doesn't slip a minute each time

/**
 * Whether it's time to read how much data the home has used. After a failure, a network whose router has given readings
 * is tried again soon, so the chart has no hole. Most routers never will, so others are only tried again the next day.
 */
export function usageDue({ minutes, checkedAt, failed, known, now }: { minutes: UsageMinutes; /** 0 before the first */ checkedAt: number; failed: boolean; known: boolean; now: number }): boolean {
  const every = minutes * 60_000;
  const wait = !failed ? every : known ? Math.min(every, 5 * 60_000) : 24 * HOUR;
  return minutes > 0 && now - checkedAt >= wait - 30_000;
}

/** Whether it's time for another quick look at who's here. `attemptedAt` is 0 before the first. */
export const presenceDue = ({ minutes, attemptedAt, now }: { minutes: PresenceMinutes; attemptedAt: number; now: number }): boolean =>
  minutes > 0 && now - attemptedAt >= minutes * 60_000 - 30_000;

/** Whether to look for a new version: once a day, or an hour after a check that failed. `attemptedAt` is 0 before the first. */
export const updateCheckDue = ({ attemptedAt, failed, now }: { attemptedAt: number; failed: boolean; now: number }): boolean =>
  now - attemptedAt >= (failed ? HOUR : 24 * HOUR);

export interface News {
  title: string;
  body: string;
  /** The page to show when it's clicked. Findings if missing */
  page?: "findings" | "overview" | "devices";
  /** The device to open on that page, by MAC address */
  device?: string;
  /** Shown even when the app is in front, because nothing on the page says it */
  always?: boolean;
}

/** What a notification says about a scan's new findings, or null if there's nothing to say. */
export function describeNews(findings: Finding[], networkName: string): News | null {
  const [first] = findings;
  if (!first) return null;
  if (findings.length === 1) return { title: first.title, body: `On ${networkName}. ${first.recommendation}` };
  const more = findings.length - 3;
  return {
    title: `${findings.length} new findings on ${networkName}`,
    body: findings.slice(0, 3).map((f) => f.title).join("\n") + (more > 0 ? `\nand ${more} more` : ""),
  };
}

export interface NamedMovement extends Movement {
  name: string;
  /** Whether a scan has found it on this network, so there are details to show */
  scanned: boolean;
}

const clock = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

/** "about 2 hours". Rounded, because checks are minutes apart */
function roughly(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  const [n, unit] = minutes < 60 ? [minutes, "minute"] : minutes < 36 * 60 ? [Math.round(minutes / 60), "hour"] : [Math.round(minutes / 1440), "day"];
  return `about ${n} ${unit}${n === 1 ? "" : "s"}`;
}

function describeMovement(m: NamedMovement, networkName: string, now: number): Omit<News, "page"> {
  if (m.type === "left") {
    const stay = Date.parse(m.lastAt) - Date.parse(m.startedAt);
    // If it was already there when checking began, how long it stayed isn't known
    return { title: `${m.name} left ${networkName}`, body: `Last seen at ${clock(m.lastAt)}${m.sawArrival && stay >= 60_000 ? `, after ${roughly(stay)}` : ""}.` };
  }
  const before = m.before ? `Last here ${roughly(now - Date.parse(m.before))} ago.` : "It hasn’t been seen here before.";
  const when = m.sawArrival ? `Joined at ${clock(m.startedAt)}.` : "It joined while your Mac wasn’t checking.";
  return { title: m.sawArrival ? `${m.name} joined ${networkName}` : `${m.name} is on ${networkName}`, body: `${when} ${before}${m.scanned ? "" : " Scan to find out more about it."}` };
}

/** What a notification says about devices that came and went, or null if there's nothing to say. */
export function describeMovements(moved: NamedMovement[], networkName: string, now: number): News | null {
  const [first] = moved;
  if (!first) return null;
  if (moved.length === 1) return { ...describeMovement(first, networkName, now), page: "devices", always: true, ...(first.scanned && { device: first.mac }) };
  const more = moved.length - 3;
  return {
    title: `${moved.length} devices came or went on ${networkName}`,
    body: moved.slice(0, 3).map((m) => `${m.name} ${m.type}`).join("\n") + (more > 0 ? `\nand ${more} more` : ""),
    page: "devices",
    always: true,
  };
}
