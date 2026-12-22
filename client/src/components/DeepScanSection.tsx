import { useState } from "react";
import type { DeepScanResult, DeepScanStatus, Device, Insight, ToolStatus } from "../../../shared/types.ts";
import { startDeepScan } from "../api.ts";
import { timeAgo } from "../format.ts";
import { DrawerSection } from "./DeviceDrawer.tsx";
import { NmapNotice, NmapResults } from "./Nmap.tsx";
import { Button, ErrorText, Facts, IssueList, PortTable, Progress, cx, linkCls, muted, portRows, strong } from "./ui.tsx";

const INSIGHT_TONE: Record<Insight["tone"], string> = {
  good: "bg-emerald-500",
  neutral: "bg-slate-400",
  warn: "bg-amber-500",
  bad: "bg-red-500",
};

export const SubHeading = ({ children }: { children: React.ReactNode }) => <h4 className={cx("mb-2 font-medium", strong)}>{children}</h4>;

export function DeepScanSection({
  device: d,
  status,
  result,
  busy,
  tools,
  elsewhere,
}: {
  device: Device;
  status: DeepScanStatus | null;
  result: DeepScanResult | null;
  busy: boolean;
  tools: ToolStatus;
  /** The network to join to reach this device, when this Mac isn't on it */
  elsewhere?: string;
}) {
  const [err, setErr] = useState<string | null>(null);
  const running = status?.mac === d.mac;

  const run = () => {
    setErr(null);
    startDeepScan(d.mac).catch((e: Error) => setErr(e.message));
  };

  return (
    <DrawerSection
      title="Deep scan"
      action={
        !running &&
        !elsewhere && (
          <Button onClick={run} disabled={busy}>
            {result ? "Run again" : "Run deep scan"}
          </Button>
        )
      }
    >
      {running ? (
        <Progress message={status.progress.message} percent={status.progress.percent} />
      ) : (
        !result &&
        !elsewhere && (
          <p className="leading-6">
            Tries all 65,535 TCP ports, asks the device to identify itself over UDP, and works out its likely operating system. Usually takes
            two to three minutes.
          </p>
        )
      )}
      {err && <ErrorText>{err}</ErrorText>}
      {elsewhere && <p className="leading-6">Connect to {elsewhere} to {result ? "run it again" : "run a deep scan"}.</p>}
      {!running && !elsewhere && <NmapNotice tools={tools} />}
      {result && !running && <Results d={d} r={result} />}
      {!d.randomizedMac && <Research oui={d.mac.slice(0, 8).toUpperCase()} />}
    </DrawerSection>
  );
}

function Results({ d, r }: { d: Device; r: DeepScanResult }) {
  const p = r.ping;
  return (
    <div className="space-y-7">
      <p className={muted}>
        Last run {timeAgo(r.finishedAt)}, took {Math.round(r.durationMs / 1000)}s
        {r.ip !== d.ip && `. The device was at ${r.ip}`}
      </p>
      <IssueList findings={r.findings} />

      <ul className="space-y-4">
        {r.insights.map((i) => (
          <li key={i.label} className="flex gap-3">
            <span className={cx("mt-1.5 size-2 shrink-0 rounded-full", INSIGHT_TONE[i.tone])} aria-hidden />
            <div>
              <p className={cx("font-medium", strong)}>{i.label}</p>
              <p className="mt-0.5 leading-6">{i.text}</p>
            </div>
          </li>
        ))}
      </ul>

      <Facts
        rows={[
          ["Likely system", r.osGuess],
          ["Response time", p.avgMs != null ? `${p.avgMs} ms on average (${p.minMs} to ${p.maxMs} ms)` : "No reply to ping"],
          ["Packet loss", `${p.lossPct}%`],
          ["TTL", p.ttl ?? "Unknown"],
          ...r.names.map((n): [string, React.ReactNode] => [`${n.source} name`, n.name]),
        ]}
      />

      <div>
        <SubHeading>Open TCP ports ({r.openTcp.length} of 65,535)</SubHeading>
        {r.openTcp.length === 0 ? <p>None. The device accepts no incoming connections.</p> : <PortTable rows={portRows(r.openTcp)} />}
      </div>

      {r.nmap && <NmapResults nmap={r.nmap} />}

      <div>
        <SubHeading>UDP services</SubHeading>
        {r.udp.length === 0 ? <p>No answer from Bonjour, NetBIOS, SNMP or UPnP.</p> : <PortTable rows={r.udp} />}
      </div>
    </div>
  );
}

function Research({ oui }: { oui: string }) {
  return (
    <p className="flex flex-wrap gap-x-4 gap-y-1">
      <span>Look up its hardware prefix, {oui}:</span>
      <a className={linkCls} href={`https://maclookup.app/search/result?mac=${encodeURIComponent(oui)}`} target="_blank" rel="noreferrer">
        MAC lookup
      </a>
      <a
        className={linkCls}
        href={`https://www.google.com/search?q=${encodeURIComponent(`"${oui}" MAC address device`)}`}
        target="_blank"
        rel="noreferrer"
      >
        Web search
      </a>
    </p>
  );
}
