import { useState } from "react";
import type { AppState, HealthHours, UsageBar, UsageHistory } from "../../../shared/types.ts";
import { useUsage } from "../api.ts";
import { size, timeAgo } from "../format.ts";
import { HISTORY_RANGES, Ranges, TimeChart, moment, roundLines } from "./TimeChart.tsx";
import { ErrorText, Section, cx, linkCls, muted, strong } from "./ui.tsx";

const HOUR = 3_600_000;

/** Only shown once a router has given a reading, because most don't count data or share it */
export function DataUsage({ networkId, state }: { networkId: string; state: AppState }) {
  const [hours, setHours] = useState<HealthHours>(24);
  const { loaded, failed } = useUsage(networkId, hours, state);
  const every = state.settings.usageMinutes;
  if (!loaded) return failed ? <ErrorText>Couldn’t load the data usage history.</ErrorText> : null;
  const u = loaded.data;
  if (!u) return null;
  const total = (key: "received" | "sent") => u.bars.reduce((sum, b) => sum + b[key], u.unplaced?.[key] ?? 0);
  const charted = u.bars.some((b) => b.minutes > 0);

  return (
    <Section id="data-usage" title="Data usage" aside={<Ranges ranges={HISTORY_RANGES} value={hours} onChange={setHours} label="Data usage history shown" />}>
      <div className={cx("space-y-6", loaded.hours !== hours && "opacity-50")}>
        {charted || u.unplaced ? (
          <dl className="grid grid-cols-2 gap-x-8 gap-y-6 sm:grid-cols-4">
            {(["received", "sent"] as const).map((key) => (
              <div key={key}>
                <dt className={muted}>{key === "received" ? "Downloaded" : "Uploaded"}</dt>
                <dd className={cx("mt-1 font-display text-2xl tracking-tight", strong)}>{size(total(key))}</dd>
              </div>
            ))}
          </dl>
        ) : (
          <p>
            {every === 0
              ? "There’s nothing to show from this time, and automatic readings are off."
              : `The router’s totals were read ${timeAgo(u.latestAt)}. Usage is the difference between two readings, so it appears after the next one.`}
          </p>
        )}
        {charted && <UsageChart usage={u} hours={hours} />}
        {u.unplaced && (
          <p className="max-w-2xl leading-6">
            {size(u.unplaced.received)} of the download and {size(u.unplaced.sent)} of the upload {charted ? "isn’t on the chart" : "can’t be charted"}, because the
            readings either side were too far apart to say when it was used. That happens when your Mac is asleep or on another network.
            {u.barHours < 24 && " A longer range may be able to show it."}
          </p>
        )}
        {u.missing && <p className="max-w-2xl leading-6">The router restarted or its totals were cleared during this time, so some use before that is missing.</p>}
        <p className={cx("max-w-2xl leading-6", muted)}>
          This is your whole home’s use since {moment(u.since)}, counted by your {u.router} router and last read {timeAgo(u.latestAt)}. It doesn’t include IPv6, a newer
          kind of internet traffic, so your provider’s figure may be higher.{" "}
          {every === 0 ? "Automatic readings are off." : `It’s read every ${every < 60 ? `${every} minutes` : every === 60 ? "hour" : every === 360 ? "6 hours" : "day"}.`}{" "}
          <a href="#settings" className={linkCls}>
            Change this in Settings
          </a>
          .
        </p>
      </div>
    </Section>
  );
}

const time = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: "numeric" });
const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });

function UsageChart({ usage: u, hours }: { usage: UsageHistory; hours: number }) {
  const bars = u.bars.slice(u.bars.findIndex((b) => b.minutes > 0));
  const length = u.barHours * HOUR;
  const lines = roundLines(Math.max(1e6, ...bars.map((b) => b.received + b.sent)));
  const when = (b: UsageBar) => (u.barHours === 24 ? day(b.from) : `${day(b.from)}, ${time(b.from)} to ${time(b.to)}`);
  /** The bar's length so far, so the one still going isn't called incomplete for it */
  const partly = (b: UsageBar) => {
    const possible = (Math.min(Date.parse(b.to), Date.parse(u.latestAt)) - Date.parse(b.from)) / 60_000;
    return b.minutes < possible * 0.95;
  };
  const span = (minutes: number) => (minutes < 90 ? `${minutes} min` : `${Math.round(minutes / 60)} hours`);
  return (
    <TimeChart
      marks={bars.map((b) => ({ at: Date.parse(b.from) + length / 2, values: [b.received, b.sent] }))}
      series={["Download", "Upload"]}
      hours={hours}
      bars={length}
      top={lines.at(-1)!}
      bottom={0}
      lines={lines.slice(1)}
      labels={lines.slice(1).map((v) => ({ value: v, text: size(v).replace(".0 ", " ") }))}
      minSpan={8 * length}
      summary={`Data used by the whole home, ${u.barHours === 24 ? "by day" : u.barHours === 1 ? "by hour" : "every 6 hours"}.`}
      readout={(i) => {
        const b = bars[i]!;
        return (
          <>
            {b.minutes > 0 ? (
              <>
                <p className={cx("font-medium", strong)}>{size(b.received)} downloaded</p>
                <p className={cx("font-medium", strong)}>{size(b.sent)} uploaded</p>
                {partly(b) && <p>Only {span(b.minutes)} measured</p>}
              </>
            ) : (
              <p className={cx("font-medium", strong)}>Not measured</p>
            )}
            <p className={muted}>{when(b)}</p>
          </>
        );
      }}
      table={{
        head: ["Time", "Download", "Upload", "Measured"],
        rows: bars
          .map((b) => (b.minutes > 0 ? [when(b), size(b.received), size(b.sent), partly(b) ? `Only ${span(b.minutes)}` : "All"] : [when(b), "Not measured", "Not measured", "None"]))
          .reverse(),
      }}
    />
  );
}
