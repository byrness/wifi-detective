import type { AutoScanHours, Finding, SignalMinutes, UsageMinutes } from "../shared/types.ts";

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

/** Whether to look for a new version: once a day, or an hour after a check that failed. `attemptedAt` is 0 before the first. */
export const updateCheckDue = ({ attemptedAt, failed, now }: { attemptedAt: number; failed: boolean; now: number }): boolean =>
  now - attemptedAt >= (failed ? HOUR : 24 * HOUR);

export interface News {
  title: string;
  body: string;
  /** The page to show when it's clicked. Findings if missing */
  page?: "findings" | "overview";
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
