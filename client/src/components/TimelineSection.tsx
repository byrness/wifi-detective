import type { Device } from "../../../shared/types.ts";
import { useTimeline } from "../api.ts";
import { DrawerSection } from "./DeviceDrawer.tsx";
import { cx, muted, rule } from "./ui.tsx";

const SHOWN = 60;
const date = (iso: string) => new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

/** When a device answered, scan by scan, and what changed about it. */
export function TimelineSection({ device: d, networkId, scanId }: { device: Device; networkId: string; scanId: string }) {
  const timeline = useTimeline(networkId, d.mac, scanId);
  if (!timeline) return null;
  const scans = timeline.scans.slice(-SHOWN);
  const seen = scans.filter((s) => s.seen).length;
  const summary = scans.length === 1 ? "Found in 1 scan so far" : `Answered ${seen} of the last ${scans.length} scans`;
  return (
    <DrawerSection title="Timeline">
      <div>
        <div role="img" aria-label={summary} className="flex h-6 gap-0.5">
          {scans.map((s) => (
            <span
              key={s.at}
              title={`${date(s.at)}: ${s.seen ? "answered" : "no answer"}`}
              className={cx("max-w-4 min-w-0 flex-1 rounded-sm", s.seen ? "bg-sky-500" : "bg-slate-200 dark:bg-slate-700")}
            />
          ))}
        </div>
        <p className={cx("mt-2", muted)}>
          {summary}
          {seen < scans.length && ". Phones and other devices that sleep often miss some"}.
        </p>
      </div>
      {timeline.events.length > 0 && (
        <ol className={cx("max-h-72 divide-y divide-slate-200 overflow-y-auto border-t dark:divide-slate-800", rule)}>
          {timeline.events.map((e, i) => (
            <li key={i} className="grid grid-cols-[8.5rem_minmax(0,1fr)] gap-4 py-2.5">
              <time dateTime={e.at} className={muted}>
                {date(e.at)}
              </time>
              <span className="break-words">{e.text}</span>
            </li>
          ))}
        </ol>
      )}
    </DrawerSection>
  );
}
