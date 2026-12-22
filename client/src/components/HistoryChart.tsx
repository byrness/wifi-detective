import type { NetworkSummary, ScanHistoryEntry } from "../../../shared/types.ts";
import { DeleteScans } from "./DeleteScans.tsx";
import { Section, muted, strong, cx } from "./ui.tsx";

export function HistoryChart({ history, network, onDeleted }: { history: ScanHistoryEntry[]; network?: NetworkSummary; onDeleted: (id: string) => void }) {
  const scans = history.slice(-30);
  const latest = scans[scans.length - 1];
  return (
    <Section id="history" title="Scan history" aside={network && <DeleteScans network={network} onDeleted={onDeleted} />}>
      {scans.length < 2 || !latest ? (
        <p>Run another scan to start seeing changes over time.</p>
      ) : (
        <div className="grid gap-10 md:grid-cols-2">
          <Bars label="Security score" now={`${latest.score} of 100`} scans={scans} value={(s) => s.score} max={100} unit="score" />
          <Bars
            label="Devices online"
            now={String(latest.deviceCount)}
            scans={scans}
            value={(s) => s.deviceCount}
            max={Math.max(1, ...scans.map((s) => s.deviceCount))}
            unit="devices"
          />
        </div>
      )}
    </Section>
  );
}

const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });

function Bars({
  label,
  now,
  scans,
  value,
  max,
  unit,
}: {
  label: string;
  now: string;
  scans: ScanHistoryEntry[];
  value: (s: ScanHistoryEntry) => number;
  max: number;
  unit: string;
}) {
  return (
    <figure>
      <figcaption className="mb-4 flex items-baseline justify-between">
        <span className={cx("font-medium", strong)}>{label}</span>
        <span className="tabular-nums">Last scan {now}</span>
      </figcaption>
      <div
        role="img"
        aria-label={`${label} over the last ${scans.length} scans: ${scans.map(value).join(", ")}`}
        className="flex h-28 items-end gap-1 border-b border-slate-300 dark:border-slate-700"
      >
        {scans.map((s, i) => (
          <div
            key={s.id}
            title={`${new Date(s.finishedAt).toLocaleString()}: ${unit} ${value(s)}`}
            className="group flex h-full max-w-5 flex-1 items-end"
          >
            <div
              className={cx(
                "w-full rounded-t-sm group-hover:bg-sky-400",
                i === scans.length - 1 ? "bg-sky-500" : "bg-slate-300 dark:bg-slate-600",
              )}
              style={{ height: `${Math.max(2, (value(s) / max) * 100)}%` }}
            />
          </div>
        ))}
      </div>
      <p className={cx("mt-2 text-[13px]", muted)}>
        Last {scans.length} scans, since {day(scans[0]!.finishedAt)}
      </p>
    </figure>
  );
}
