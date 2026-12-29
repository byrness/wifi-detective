import type { ScanResult } from "../../../shared/types.ts";
import { channelReport } from "../../../shared/channel.ts";
import { timeAgo } from "../format.ts";
import { Section, cx, muted, strong } from "./ui.tsx";

/** The Wi-Fi channel this Mac was on in the last scan, and anything about it that's worth changing */
export function ChannelSection({ scan }: { scan: ScanResult }) {
  const report = channelReport(scan.network.wifi);
  return (
    <Section id="channel" title="Channel">
      {!report ? (
        <p className="max-w-2xl leading-6">The last scan couldn’t tell which channel your Mac was on. That’s normal if it was connected by cable. Scan again while on Wi-Fi to check.</p>
      ) : (
        <div className="max-w-2xl space-y-5 leading-6">
          <p>
            <span className={cx("font-medium", strong)}>
              Channel {report.channel.number} on {report.channel.band}
            </span>
            {report.channel.widthMhz && `, ${report.channel.widthMhz} MHz wide`}. {sharing(report)}
          </p>
          {report.tips.length > 0 ? (
            <ul className="space-y-4">
              {report.tips.map((t) => (
                <li key={t.title}>
                  <p className={cx("font-medium", strong)}>{t.title}</p>
                  <p className="mt-1">{t.text}</p>
                </li>
              ))}
            </ul>
          ) : (
            <p>
              Nothing here needs changing. If Wi-Fi is unreliable even close to the router, set its channel to Auto and restart it, so it can choose again.
            </p>
          )}
          <p className={muted}>
            From the scan {timeAgo(scan.finishedAt)}, so it’s for where your Mac was then. Some nearby networks may be your own access points, and macOS doesn’t say how strong most of them are, so the
            count is only a rough guide.
          </p>
        </div>
      )}
    </Section>
  );
}

function sharing({ sharing: n, nearby }: { sharing: number; nearby: number }) {
  if (!nearby) return "macOS didn’t list any nearby networks, so there’s no telling how busy it is.";
  if (nearby === 1) return `The one nearby network ${n ? "overlapped" : "didn’t overlap"} it.`;
  return `${n || "None"} of ${nearby} nearby networks overlapped it.`;
}
