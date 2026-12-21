import type { Device, ScanProgress, ScanResult } from "../../../shared/types.ts";
import { deviceName, timeAgo } from "../format.ts";
import { Button, Progress, cx } from "./ui.tsx";

export function Hero({
  scan,
  issues,
  risky,
  scanning,
  busy,
  connected,
  progress,
  error,
  onScan,
  onSelect,
}: {
  scan: ScanResult | null;
  issues: number;
  risky: Set<string | undefined>;
  scanning: boolean;
  busy: boolean;
  connected: boolean;
  progress: ScanProgress | null;
  error: string | null;
  onScan: () => void;
  onSelect: (mac: string) => void;
}) {
  const untrusted = scan?.devices.filter((d) => !d.trusted).length ?? 0;
  const arrivals = scan?.devices.filter((d) => d.isNew).length ?? 0;
  const n = (v: number | string) => <span className="font-medium text-white tabular-nums">{v}</span>;

  return (
    <div className="bg-slate-900 dark:border-b dark:border-slate-800">
      <div
        className={cx(
          "mx-auto grid max-w-7xl items-center gap-x-16 gap-y-12 px-4 py-14 sm:px-6 lg:px-8 lg:py-20",
          scan && "lg:grid-cols-2",
        )}
      >
        <div className="max-w-xl">
          <h1 className="font-display text-4xl tracking-tight text-balance text-white sm:text-5xl">
            {!scan
              ? "See who’s on your network"
              : issues === 0
                ? "Nothing needs your attention"
                : `${issues} issue${issues === 1 ? "" : "s"} need${issues === 1 ? "s" : ""} your attention`}
          </h1>
          <p className="mt-4 text-lg leading-8 text-slate-400">
            {!scan ? (
              "Find every device, check it for risky open services, and review your Wi-Fi security. A scan takes about a minute, and the results stay on this computer."
            ) : (
              <>
                Your network scores {n(scan.score)} out of 100. {n(scan.devices.length)} devices are online
                {arrivals > 0 && <>, {n(arrivals)} of them new</>}
                {untrusted > 0 ? <>, and you haven’t marked {n(untrusted)} as trusted yet.</> : <>, and you trust them all.</>}
              </>
            )}
          </p>

          <div className="mt-8 min-h-10">
            {scanning ? (
              <Progress message={progress?.message ?? "Starting…"} percent={progress?.percent ?? 0} onDark />
            ) : (
              <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
                <Button variant="primary" onClick={onScan} disabled={busy || !connected}>
                  {scan ? "Scan again" : "Scan network"}
                </Button>
                {scan && (
                  <span className="text-slate-400">
                    {busy ? "Waiting for the deep scan to finish" : `Last scan ${timeAgo(scan.finishedAt)}, took ${Math.round(scan.durationMs / 1000)}s`}
                  </span>
                )}
              </div>
            )}
          </div>
          {error && (
            <p role="alert" className="mt-4 text-red-400">
              The scan failed: {error}
            </p>
          )}
        </div>
        {scan && <AddressMap cidr={scan.network.cidr} devices={scan.devices} risky={risky} onSelect={onSelect} />}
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
    <figure className="w-full rounded-2xl bg-slate-950/50 p-5 ring-1 ring-white/10 sm:p-6">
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
