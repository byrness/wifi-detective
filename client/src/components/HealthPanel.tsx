import { useState } from "react";
import type { AppState, ConnectionCheck, Delay, HealthHours, ScanResult, SignalPoint, SpeedTest } from "../../../shared/types.ts";
import { findSlowdown, lineText } from "../../../shared/slowdown.ts";
import { runConnectionCheck, runSpeedTest, useHealth } from "../api.ts";
import { SIGNAL_LEVELS, signalQuality, timeAgo } from "../format.ts";
import { DeviceSignals } from "./DeviceSignals.tsx";
import { TableView, TimeChart, moment } from "./TimeChart.tsx";
import { Button, ErrorText, Section, cx, linkCls, muted, strong } from "./ui.tsx";

const SIGNAL_RANGES: [HealthHours, string][] = [
  [24, "24 hours"],
  [168, "7 days"],
  [720, "30 days"],
];
/** Speed tests are kept for longer than signal readings, and there are far fewer of them */
const SPEED_RANGES: [number, string][] = [...SIGNAL_RANGES, [8760, "1 year"]];

export function HealthPanel({
  networkId,
  scan,
  state,
  busy,
  offline,
  elsewhere,
  onSelect,
  onShowWeak,
}: {
  networkId: string;
  scan: ScanResult;
  state: AppState;
  /** A scan or speed test is running */
  busy: boolean;
  offline: boolean;
  /** The network to join to test it, when this Mac isn't on it */
  elsewhere?: string;
  onSelect: (mac: string) => void;
  onShowWeak: () => void;
}) {
  const [hours, setHours] = useState<HealthHours>(24);
  const [speedHours, setSpeedHours] = useState(720);
  const [err, setErr] = useState<string | null>(null);
  const [checkErr, setCheckErr] = useState<string | null>(null);
  const { health, failed } = useHealth(networkId, hours, state);
  const every = state.settings.signalMinutes;
  const running = elsewhere ? null : state.healthTest;
  const testing = running === "speed";
  // The buttons are off while a scan runs, so say why
  const waiting = state.scanning ? "Waiting for the network scan to finish" : state.deepScan ? "Waiting for the deep scan to finish" : null;

  if (!health) return failed ? <ErrorText>Couldn’t load this page’s history.</ErrorText> : <p role="status">Loading…</p>;
  const { latestSignal, speedTests, checks } = health.data;
  const shownTests = speedTests.filter((t) => Date.parse(t.at) >= Date.now() - speedHours * 3_600_000);

  const test = () => {
    setErr(null);
    runSpeedTest().catch((e: Error) => setErr(e.message));
  };
  const check = () => {
    setCheckErr(null);
    runConnectionCheck().catch((e: Error) => setCheckErr(e.message));
  };

  return (
    <div className="space-y-14">
      <Section id="signal" title="Wi-Fi signal" aside={<Ranges ranges={SIGNAL_RANGES} value={hours} onChange={setHours} label="Signal history shown" />}>
        {latestSignal && (
          <p className="mb-4">
            <span className={cx("font-medium", strong)}>
              {signalQuality(latestSignal.dbm)} ({latestSignal.dbm} dBm)
            </span>
            , measured {timeAgo(latestSignal.at)}.{signalQuality(latestSignal.dbm) === "Weak" && " Moving closer to the router or adding an access point would help."}
          </p>
        )}
        {health.data.signal.length ? (
          <div className={cx(health.hours !== hours && "opacity-50")}>
            <SignalChart points={health.data.signal} hours={health.hours} stepMinutes={health.data.stepMinutes} />
          </div>
        ) : (
          <p>
            {latestSignal
              ? "There are no readings from this time. Choose a longer one to see earlier readings."
              : every === 0
                ? "There are no readings yet, and automatic checks are off."
                : "There are no readings yet. They’re taken while your Mac is on this network’s Wi-Fi, so there won’t be any if it’s connected by cable."}
          </p>
        )}
        <p className={cx("mt-4 max-w-2xl leading-6", muted)}>
          {every === 0
            ? "Automatic checks are off, so only network scans add readings."
            : `Checked automatically every ${every === 1 ? "minute" : `${every} minutes`} while Wi-Fi Detective is running.`}{" "}
          <a href="#settings" className={linkCls}>
            Change this in Settings
          </a>
          . This is the signal at this Mac, so on a laptop it changes as you move around.
          {!scan.network.routerDetails && " It can’t show how well your other devices are connected."}
        </p>
      </Section>

      <DeviceSignals scan={scan} history={health.data.weakSignals} onSelect={onSelect} onShowWeak={onShowWeak} />

      <Section
        id="speed"
        title="Internet speed"
        aside={speedTests.length > 0 && <Ranges ranges={SPEED_RANGES} value={speedHours} onChange={setSpeedHours} label="Speed test history shown" />}
      >
        <div className="space-y-6">
          {speedTests[0] && <Latest test={speedTests[0]} />}
          {shownTests.length > 0 ? (
            <SpeedChart tests={shownTests} hours={speedHours} />
          ) : (
            <p>{speedTests.length ? "There are no speed tests from this time. Choose a longer one to see earlier tests." : "There are no speed tests yet."}</p>
          )}
          {err && <ErrorText>{err}</ErrorText>}
          <div role="status">{testing && <p className={cx("font-medium", strong)}>Testing your connection. Speeds will be slower for everyone until it finishes.</p>}</div>
          {!elsewhere && (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <Button onClick={test} disabled={busy || offline}>
                {testing ? "Testing…" : speedTests.length ? "Test again" : "Run speed test"}
              </Button>
              <span role="status">{waiting ?? (running === "connection" && "Waiting for the connection check to finish")}</span>
            </div>
          )}
          <p className={cx("max-w-2xl leading-6", muted)}>
            {elsewhere
              ? `Connect to ${elsewhere} to test its speed.`
              : "This uses the speed test built into macOS, which connects to Apple’s servers. It also times replies from your router and from a public server run by Cloudflare or Google, for the slowdown check below. It takes about 30 seconds and can use several hundred megabytes, or 2 GB or more on a fast connection, so it only runs when you start it."}
          </p>
        </div>
      </Section>

      <Section id="slowdown" title="Where’s the slowdown?">
        <div className="space-y-6">
          {checks[0] ? <Slowdown check={checks[0]} /> : <p>There are no checks yet.</p>}
          {checks.length > 0 && <CheckTable checks={checks} />}
          {checkErr && <ErrorText>{checkErr}</ErrorText>}
          {!elsewhere && (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <Button onClick={check} disabled={busy || offline}>
                {running === "connection" ? "Checking…" : checks.length ? "Check again" : "Quick check"}
              </Button>
              <span role="status">{waiting ?? (testing && "Checking as part of the speed test")}</span>
            </div>
          )}
          <p className={cx("max-w-2xl leading-6", muted)}>
            {elsewhere
              ? `Connect to ${elsewhere} to check it.`
              : "This compares how quickly your router replies with how quickly the internet does. It takes about 10 to 15 seconds, uses almost no data, and contacts a public server run by Cloudflare, or Google if that doesn’t reply. If your router shares how its line to your provider is doing, that’s read too. It only runs when you start it, or as part of a speed test, which also shows what happens when the connection is busy."}
          </p>
        </div>
      </Section>
    </div>
  );
}

const TONE = { good: "text-emerald-700 dark:text-emerald-400", bad: "text-amber-700 dark:text-amber-400", unknown: strong };

const reply = (d: Delay | null | undefined) => (!d || d.ms === null ? "No reply" : `${Math.round(d.ms)} ms${d.lostPct ? `, ${d.lostPct}% lost` : ""}`);

function Slowdown({ check: c }: { check: ConnectionCheck }) {
  const answer = findSlowdown(c);
  const stats: [string, string][] = [
    ["Router", reply(c.quiet.router)],
    ["Internet", reply(c.quiet.internet)],
  ];
  if (c.busy) stats.push(["Router when busy", reply(c.busy.router)], ["Internet when busy", reply(c.busy.internet)]);
  return (
    <div>
      <p className={cx("text-base font-medium", TONE[answer.tone])}>{answer.title}</p>
      <p className="mt-1 max-w-2xl leading-6">{answer.text}</p>
      <dl className="mt-6 grid grid-cols-2 gap-x-8 gap-y-6 sm:grid-cols-4">
        {stats.map(([label, value]) => (
          <div key={label}>
            <dt className={muted}>{label}</dt>
            <dd className={cx("mt-1 font-display text-2xl tracking-tight", strong)}>{value}</dd>
          </div>
        ))}
      </dl>
      {c.line && (
        <p className="mt-6 max-w-2xl leading-6">
          <span className={cx("font-medium", strong)}>{c.line.provider} line:</span> {lineText(c.line).toLowerCase()}.{" "}
          <span className={muted}>
            {c.line.up === null
              ? `Your ${c.line.router} router usually says how it’s doing, but its page couldn’t be read.`
              : `This comes from your ${c.line.router} router. It covers the line between your home and ${c.line.provider}, not the rest of the internet.`}
          </span>
        </p>
      )}
      <p className={cx("mt-4", muted)}>Checked {timeAgo(c.at)}. Times are how long a reply takes. The internet’s includes the trip through your router.</p>
    </div>
  );
}

const CheckTable = ({ checks }: { checks: ConnectionCheck[] }) => (
  <TableView
    head={["Checked", "Answer", "Router", "Internet", "Router when busy", "Internet when busy", ...(checks.some((c) => c.line) ? ["Provider’s line"] : [])]}
    rows={checks.map((c) => [
      moment(c.at),
      findSlowdown(c).title,
      reply(c.quiet.router),
      reply(c.quiet.internet),
      c.busy ? reply(c.busy.router) : "Not tested",
      c.busy ? reply(c.busy.internet) : "Not tested",
      ...(checks.some((x) => x.line) ? [c.line ? lineText(c.line) : "Not checked"] : []),
    ])}
  />
);

function Ranges<T extends number>({ ranges, value, onChange, label }: { ranges: [T, string][]; value: T; onChange: (v: T) => void; label: string }) {
  return (
    <div role="group" aria-label={label} className="flex gap-5">
      {ranges.map(([h, text]) => (
        <button
          key={h}
          type="button"
          aria-pressed={value === h}
          onClick={() => onChange(h)}
          className={cx(
            "border-b-2 py-1 font-medium",
            value === h
              ? "border-sky-500 text-sky-700 dark:text-sky-400"
              : "border-transparent text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white",
          )}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

const SIGNAL_TOP = -35;
const SIGNAL_BOTTOM = -90;
/** Each level's name goes halfway up the band it covers */
const SIGNAL_LABELS = SIGNAL_LEVELS.map((l, i) => ({
  text: l.label,
  value: ((SIGNAL_LEVELS[i - 1]?.from ?? SIGNAL_TOP) + Math.max(l.from, SIGNAL_BOTTOM)) / 2,
}));

const level = (dbm: number) => `${signalQuality(dbm)} (${dbm} dBm)`;

function SignalChart({ points, hours, stepMinutes }: { points: SignalPoint[]; hours: number; stepMinutes: number }) {
  const step = stepMinutes * 60_000;
  const average = Math.round(points.reduce((s, p) => s + p.average, 0) / points.length);
  return (
    <TimeChart
      // A point stands for a stretch of time, so it goes in the middle of it
      marks={points.map((p) => ({ at: Date.parse(p.at) + step / 2, values: [p.average] }))}
      series={["Wi-Fi signal"]}
      hours={hours}
      top={SIGNAL_TOP}
      bottom={SIGNAL_BOTTOM}
      lines={SIGNAL_LEVELS.slice(0, -1).map((l) => l.from)}
      labels={SIGNAL_LABELS}
      minSpan={6 * step}
      maxGap={2 * step}
      summary={`Wi-Fi signal over time, ${signalQuality(average).toLowerCase()} on average at ${average} dBm.`}
      readout={(i) => {
        const p = points[i]!;
        return (
          <>
            <p className={cx("font-medium", strong)}>{level(p.average)}</p>
            {p.low !== p.high && (
              <p>
                Between {p.low} and {p.high} dBm
              </p>
            )}
            <p className={muted}>{moment(p.at)}</p>
          </>
        );
      }}
      table={{
        head: ["From", "Average", "Lowest", "Highest"],
        rows: points.map((p) => [moment(p.at), level(p.average), `${p.low} dBm`, `${p.high} dBm`]).reverse(),
      }}
    />
  );
}

const mbps = (n: number) => `${n < 10 ? n.toFixed(1) : Math.round(n)} Mbps`;
const ms = (n: number | null) => (n === null ? "Unknown" : `${Math.round(n)} ms`);
const size = (bytes: number) => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.round(bytes / 1e6)} MB`);

/** A round step that covers the fastest result in two to five lines */
function speedStep(max: number): number {
  const unit = 10 ** Math.floor(Math.log10(max));
  return [0.2, 0.5, 1, 2].map((m) => m * unit).find((s) => max / s <= 5)!;
}

/** Takes tests latest first, as they're listed */
function SpeedChart({ tests, hours }: { tests: SpeedTest[]; hours: number }) {
  const ordered = [...tests].reverse();
  const step = speedStep(Math.max(...tests.flatMap((t) => [t.downMbps, t.upMbps])));
  const count = Math.ceil(Math.max(...tests.flatMap((t) => [t.downMbps, t.upMbps])) / step);
  const lines = Array.from({ length: count + 1 }, (_, i) => Number((i * step).toPrecision(3)));
  const latest = tests[0]!;
  return (
    <TimeChart
      marks={ordered.map((t) => ({ at: Date.parse(t.at), values: [t.downMbps, t.upMbps] }))}
      series={["Download", "Upload"]}
      hours={hours}
      top={lines.at(-1)!}
      bottom={0}
      lines={lines.slice(1)}
      labels={lines.slice(1).map((v) => ({ value: v, text: `${v} Mbps` }))}
      minSpan={10 * 60_000}
      dots
      summary={`Internet speed over ${tests.length} ${tests.length === 1 ? "test" : "tests"}. The latest was ${mbps(latest.downMbps)} down and ${mbps(latest.upMbps)} up.`}
      readout={(i) => {
        const t = ordered[i]!;
        return (
          <>
            <p className={cx("font-medium", strong)}>{mbps(t.downMbps)} download</p>
            <p className={cx("font-medium", strong)}>{mbps(t.upMbps)} upload</p>
            <p>
              Delay {ms(t.idleMs)} quiet, {ms(t.busyMs)} busy
            </p>
            <p className={muted}>{moment(t.at)}</p>
          </>
        );
      }}
      table={{
        head: ["Tested", "Download", "Upload", "Delay when quiet", "Delay when busy", "Wi-Fi signal"],
        rows: tests.map((t) => [
          moment(t.at),
          mbps(t.downMbps),
          mbps(t.upMbps),
          ms(t.idleMs),
          ms(t.busyMs),
          t.signalDbm === null ? "Not on Wi-Fi" : level(t.signalDbm),
        ]),
      }}
    />
  );
}

function Latest({ test: t }: { test: SpeedTest }) {
  const stats = [
    ["Download", mbps(t.downMbps)],
    ["Upload", mbps(t.upMbps)],
    ["Delay when quiet", ms(t.idleMs)],
    ["Delay when busy", ms(t.busyMs)],
  ] as const;
  return (
    <div>
      <dl className="grid grid-cols-2 gap-x-8 gap-y-6 sm:grid-cols-4">
        {stats.map(([label, value]) => (
          <div key={label}>
            <dt className={muted}>{label}</dt>
            <dd className={cx("mt-1 font-display text-2xl tracking-tight", strong)}>{value}</dd>
          </div>
        ))}
      </dl>
      <p className={cx("mt-4 max-w-2xl leading-6", muted)}>
        Tested {timeAgo(t.at)}
        {t.signalDbm !== null && ` with ${signalQuality(t.signalDbm).toLowerCase()} Wi-Fi signal`}
        {t.bytesUsed !== null && `, using ${size(t.bytesUsed)}`}. Delay is how long a reply takes. If it’s much higher when busy, calls and games can stutter while something
        else is downloading.
      </p>
    </div>
  );
}
