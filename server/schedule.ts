import type { AutoScanHours, Finding, SignalMinutes } from "../shared/types.ts";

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

export interface News {
  title: string;
  body: string;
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
