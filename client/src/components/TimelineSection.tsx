import type { Device, Visit } from "../../../shared/types.ts";
import { useTimeline } from "../api.ts";
import { DrawerSection, cx, muted, rule, strong } from "./ui.tsx";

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
      {timeline.visits.length > 0 && <Visits visits={timeline.visits} />}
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

const time = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
const sameDay = (a: string, b: string) => new Date(a).toDateString() === new Date(b).toDateString();

/** "Dec 5, 4:12 PM to about 6:05 PM", without claiming to know what happened while nothing was checking */
function visitText({ startedAt, sawArrival, lastAt, state }: Visit): string {
  const start = sawArrival ? date(startedAt) : `${date(startedAt)} or earlier`;
  if (state === "here") return `${start}, still here`;
  const end = sameDay(startedAt, lastAt) ? time(lastAt) : date(lastAt);
  return state === "left" ? `${start} to about ${end}` : `${start} to ${end} or later`;
}

function Visits({ visits }: { visits: Visit[] }) {
  return (
    <div>
      <h4 className={cx("mb-1 font-medium", strong)}>Visits</h4>
      <ol className="max-h-56 overflow-y-auto">
        {visits.map((v) => (
          <li key={v.startedAt} className="py-1">
            {visitText(v)}
          </li>
        ))}
      </ol>
      {visits.some((v) => !v.sawArrival || v.state === "unknown") && (
        <p className={cx("mt-1", muted)}>“Or earlier” and “or later” mean it was here when checking started or stopped, such as when your Mac went to sleep.</p>
      )}
    </div>
  );
}
