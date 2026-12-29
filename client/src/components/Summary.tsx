import { X } from "lucide-react";
import type { AppState, Device, Problem, ScanProgress, ScanResult } from "../../../shared/types.ts";
import { deviceName, timeAgo } from "../format.ts";
import { Button, IconButton, Progress, cx, muted, rule, strong } from "./ui.tsx";

const PANEL = "rounded-2xl bg-slate-900 p-5 ring-1 ring-white/10 sm:p-6 dark:bg-slate-950/50";

interface Status {
  scan: ScanResult | null;
  blocked: boolean;
  scanning: boolean;
  busy: boolean;
  healthTest: AppState["healthTest"];
  connected: boolean;
  progress: ScanProgress | null;
  onScan: () => void;
  /** The results shown are of a network this Mac isn't on now */
  elsewhere?: boolean;
  /** This Mac isn't on any network, so there's nothing to scan */
  offline?: boolean;
}

export const TEST_NAME = { speed: "speed test", connection: "connection check", room: "room check" };

const lastScan = ({ scan, busy, scanning, healthTest }: Status) =>
  busy && !scanning ? `Waiting for the ${healthTest ? TEST_NAME[healthTest] : "deep scan"} to finish` : scan && `Scanned ${timeAgo(scan.finishedAt)}, took ${Math.round(scan.durationMs / 1000)}s`;

function ScanAction({ scan, scanning, busy, connected, progress, onScan, onDark, elsewhere, offline }: Status & { onDark?: boolean }) {
  return scanning ? (
    <Progress message={progress?.message ?? "Starting…"} percent={progress?.percent ?? 0} onDark={onDark} />
  ) : (
    <Button variant="primary" onClick={onScan} disabled={busy || !connected || offline}>
      {elsewhere ? "Scan connected network" : scan ? "Scan again" : "Scan network"}
    </Button>
  );
}

const PROBLEM: Record<Problem["kind"], string> = { scan: "The scan didn’t finish", "deep-scan": "The deep scan didn’t finish", command: "About your Terminal command" };

/** Something that went wrong in the background, shown on every page until it's dismissed or a new scan starts. */
export function ProblemNotice({ problem, onDismiss }: { problem: Problem; onDismiss: () => void }) {
  return (
    <div role="alert" className="mb-6 flex items-start gap-4 rounded-lg bg-red-50 px-4 py-3 leading-6 text-red-900 dark:bg-red-950/40 dark:text-red-200">
      <div className="min-w-0 flex-1">
        <p className="font-medium">{PROBLEM[problem.kind]}</p>
        <p className="break-words">{problem.message}</p>
      </div>
      <IconButton onClick={onDismiss} aria-label="Dismiss">
        <X size={18} />
      </IconButton>
    </div>
  );
}

/** The score and scan button, kept in reach on the views a scan updates. */
export function StatusBar(status: Status & { scan: ScanResult }) {
  const { scan, scanning, blocked } = status;
  return (
    <div className={cx("mb-8 border-b pb-6", rule)}>
      {blocked && !scanning && <BlockedNotice hasResults />}
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <a href="#overview" className="group flex items-center gap-3" aria-label={`Security score ${scan.score} out of 100, go to the overview`}>
          <span className={cx("font-display text-2xl tabular-nums", scoreColor(scan.score, true))}>{scan.score}</span>
          <span className={cx("font-medium group-hover:underline", strong)}>{scoreLabel(scan.score)}</span>
        </a>
        {!scanning && <span className={cx("mr-auto", muted)}>{lastScan(status)}</span>}
        <div className={cx(scanning && "min-w-64 flex-1")}>
          <ScanAction {...status} />
        </div>
      </div>
    </div>
  );
}

export function Summary({
  issues,
  risky,
  onSelect,
  empty = ["No scans yet", "A scan finds every device on your network, checks for risky open services and reviews your Wi-Fi security. It takes about a minute, and the results stay on this computer."],
  ...status
}: Status & {
  issues: number;
  risky: Set<string | undefined>;
  onSelect: (mac: string) => void;
  /** Heading and text when there's no scan to show */
  empty?: [string, string];
}) {
  const { scan, scanning, blocked } = status;
  const count = (test: (d: Device) => boolean) => scan?.devices.filter(test).length ?? 0;
  const untrusted = count((d) => !d.trusted);
  const arrivals = count((d) => d.isNew) + (scan?.offlineDevices.filter((d) => d.isNew).length ?? 0);

  return (
    <>
      {blocked && !scanning && <BlockedNotice hasResults={!!scan} />}
      {!scan ? (
        <div className={cx(PANEL, "max-w-2xl")}>
          <h2 className="font-display text-xl tracking-tight text-white">{empty[0]}</h2>
          <p className="mt-2 mb-6 leading-6 text-slate-400">{empty[1]}</p>
          <ScanAction {...status} onDark />
        </div>
      ) : (
        <div className="space-y-6">
          <section aria-label="Security score" className={cx(PANEL, "space-y-6")}>
            <div className="flex items-center gap-5 sm:gap-7">
              <ScoreDonut score={scan.score} />
              <div className="min-w-0 flex-1">
                <h2 className="font-display text-xl tracking-tight text-white sm:text-2xl">{scoreLabel(scan.score)}</h2>
                <p className="mt-1 mb-4 text-slate-400">{lastScan(status)}</p>
                <ScanAction {...status} onDark />
              </div>
            </div>
            <dl className="grid grid-cols-2 gap-y-4 border-t border-white/10 pt-5 sm:grid-cols-4">
              <Stat label="Devices online" value={scan.devices.length} />
              <Stat label="New" value={arrivals} tone={arrivals ? "text-sky-400" : undefined} />
              <Stat label="Not trusted" value={untrusted} />
              <Stat label={issues === 1 ? "Issue" : "Issues"} value={issues} tone={issues ? "text-amber-400" : undefined} />
            </dl>
          </section>
          <AddressMap cidr={scan.network.cidr} devices={scan.devices} risky={risky} onSelect={onSelect} />
        </div>
      )}
    </>
  );
}

const isDesktopApp = navigator.userAgent.includes("Electron");

function BlockedNotice({ hasResults }: { hasResults: boolean }) {
  return (
    <div role="alert" className={cx(PANEL, "mb-6 ring-amber-400/60!")}>
      <h2 className="font-display text-xl tracking-tight text-amber-400">macOS is blocking the scan</h2>
      <p className="mt-2 max-w-3xl leading-6 text-slate-300">
        Wi-Fi Detective can’t reach the devices on your network, so the scan was stopped.
        {hasResults && " The results shown are from an earlier scan."}
      </p>
      <p className="mt-2 max-w-3xl leading-6 text-slate-300">
        In System Settings, go to Privacy &amp; Security, then Local Network. Turn on{" "}
        {isDesktopApp ? "Wi-Fi Detective" : "the app you started it from, such as Terminal or node"}, then scan again.
      </p>
      <a
        href="x-apple.systempreferences:com.apple.preference.security?Privacy_LocalNetwork"
        target="_blank"
        rel="noreferrer"
        className="mt-4 inline-block font-medium text-sky-400 hover:text-sky-300"
      >
        Open Local Network settings
      </a>
    </div>
  );
}

function scoreLabel(score: number) {
  if (score >= 90) return "Looking good";
  if (score >= 75) return "Mostly secure";
  if (score >= 50) return "Needs attention";
  return "At risk";
}

/** Darker shades are needed for text on the light theme's white background. */
function scoreColor(score: number, onPage = false) {
  if (score >= 90) return onPage ? "text-emerald-700 dark:text-emerald-400" : "text-emerald-400";
  if (score >= 75) return onPage ? "text-sky-700 dark:text-sky-400" : "text-sky-400";
  if (score >= 50) return onPage ? "text-amber-700 dark:text-amber-400" : "text-amber-400";
  return onPage ? "text-red-700 dark:text-red-400" : "text-red-400";
}

function Stat({ label, value, tone = "text-white" }: { label: string; value: number; tone?: string }) {
  return (
    <div className="flex flex-col-reverse">
      <dt className="text-[13px] text-slate-400">{label}</dt>
      <dd className={cx("font-display text-2xl tabular-nums", tone)}>{value}</dd>
    </div>
  );
}

function ScoreDonut({ score }: { score: number }) {
  const r = 50;
  const length = 2 * Math.PI * r;
  return (
    <div role="img" aria-label={`Security score ${score} out of 100`} className="relative size-28 shrink-0 sm:size-36">
      <svg viewBox="0 0 120 120" className="size-full -rotate-90" fill="none" strokeWidth="11">
        <circle cx="60" cy="60" r={r} className="stroke-slate-800" />
        {score > 0 && (
          <circle
            cx="60"
            cy="60"
            r={r}
            stroke="currentColor"
            strokeDasharray={`${(length * score) / 100} ${length}`}
            className={cx("transition-[stroke-dasharray] duration-500", scoreColor(score))}
          />
        )}
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="font-display text-3xl leading-none text-white tabular-nums sm:text-4xl">{score}</span>
        <span className="mt-1 text-[13px] text-slate-400">of 100</span>
      </div>
    </div>
  );
}

const CELL = {
  issue: "bg-amber-400 hover:bg-amber-300",
  trusted: "bg-sky-400 hover:bg-sky-300",
  untrusted: "bg-slate-400 hover:bg-slate-200",
};

/** All 256 addresses in the scanned /24, with a clickable cell wherever a device answered. */
function AddressMap({
  cidr,
  devices,
  risky,
  onSelect,
}: {
  cidr: string;
  devices: Device[];
  risky: Set<string | undefined>;
  onSelect: (mac: string) => void;
}) {
  const byHost = new Map(devices.map((d) => [Number(d.ip.split(".")[3]), d]));
  return (
    <figure className={PANEL}>
      <figcaption className="mb-5 flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
        <span className="font-medium text-white">Address map</span>
        <span className="font-mono text-[13px] text-slate-400">{cidr}</span>
      </figcaption>
      <div className="grid grid-cols-[repeat(16,minmax(0,1fr))] gap-1 sm:grid-cols-[repeat(32,minmax(0,1fr))] sm:gap-[5px]">
        {Array.from({ length: 256 }, (_, i) => {
          const d = byHost.get(i);
          if (!d) return <span key={i} className="aspect-square rounded-[3px] bg-slate-800" />;
          const state = risky.has(d.mac) ? "issue" : d.trusted ? "trusted" : "untrusted";
          const label = `${deviceName(d)}, ${d.ip}${state === "issue" ? ", has an issue" : state === "trusted" ? ", trusted" : ", not trusted yet"}`;
          return (
            <button
              key={i}
              type="button"
              title={label}
              aria-label={label}
              onClick={() => onSelect(d.mac)}
              className={cx("aspect-square rounded-[3px]", CELL[state])}
            />
          );
        })}
      </div>
      <ul className="mt-5 flex flex-wrap gap-x-5 gap-y-1 text-[13px] text-slate-400">
        <Key className="bg-sky-400">Trusted</Key>
        <Key className="bg-slate-400">Not trusted yet</Key>
        <Key className="bg-amber-400">Has an issue</Key>
        <Key className="bg-slate-800">No answer</Key>
      </ul>
    </figure>
  );
}

function Key({ className, children }: { className: string; children: React.ReactNode }) {
  return (
    <li className="flex items-center gap-2">
      <span className={cx("size-2.5 rounded-[3px]", className)} aria-hidden />
      {children}
    </li>
  );
}
