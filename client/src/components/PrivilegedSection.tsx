import { useEffect, useState } from "react";
import type { Device, PrivilegedRequest, PrivilegedScanResult } from "../../../shared/types.ts";
import { cancelPrivilegedScan, preparePrivilegedScan } from "../api.ts";
import { timeAgo } from "../format.ts";
import { SubHeading } from "./DeepScanSection.tsx";
import { Bar, Button, Command, DrawerSection, ErrorText, IssueList, PortTable, ScriptOutput, cx, linkCls, muted, portRows, strong } from "./ui.tsx";

export function PrivilegedSection({
  device: d,
  request,
  result,
  onGoToDhcp,
  problem,
  elsewhere,
  listed,
}: {
  device: Device;
  /** Findings already shown at the top of the panel */
  listed: Set<string>;
  request: PrivilegedRequest | null;
  result: PrivilegedScanResult | null;
  onGoToDhcp: () => void;
  /** Why the last command's result couldn't be used */
  problem: string | null;
  /** The network to join to reach this device, when this Mac isn't on it */
  elsewhere?: string;
}) {
  const [err, setErr] = useState<string | null>(null);

  const prepare = () => {
    setErr(null);
    preparePrivilegedScan(d.mac).catch((e: Error) => setErr(e.message));
  };

  // A device that isn't answering, or has no IPv4 address, can't be scanned now, but earlier results still help
  const unreachable = elsewhere ? `Connect to ${elsewhere} to run it again.` : d.offline ? "This device didn’t answer the latest scan, so it can’t be run again now." : d.ip.includes(":") ? "This needs an IPv4 address." : null;
  if (unreachable && !request)
    return result ? (
      <DrawerSection title="Privileged scan">
        <p className="leading-6">{unreachable}</p>
        <PrivilegedResults r={result} listed={listed} />
      </DrawerSection>
    ) : null;
  return (
    <DrawerSection title="Privileged scan" action={!request && <Button onClick={prepare}>{result ? "Run again" : "Prepare command"}</Button>}>
      {!request && !result && (
        <div className="space-y-3 leading-6">
          <p>
            Checks this device’s 100 most common UDP and TCP ports and fingerprints its operating system. That needs administrator rights, so you
            run the command yourself in Terminal and this app never gets root access. Takes about 5 to 20 minutes.
          </p>
          <p>
            Only looking for unexpected DHCP servers? That covers your whole network and takes about 10 seconds.{" "}
            <button type="button" className={linkCls} onClick={onGoToDhcp}>
              Go to DHCP servers
            </button>
          </p>
        </div>
      )}
      {(err ?? (!request && problem)) && <ErrorText>{err ?? problem}</ErrorText>}
      {request && (
        <PendingCommand
          request={request}
          onCancel={() => {
            setErr(null);
            cancelPrivilegedScan(d.mac).catch((e: Error) => setErr(e.message));
          }}
          note="You can close this panel. Results are imported automatically when nmap finishes."
        />
      )}
      {result && !request && <PrivilegedResults r={result} listed={listed} />}
    </DrawerSection>
  );
}

export function PendingCommand({ request, onCancel, note }: { request: PrivilegedRequest; onCancel: () => void; note: string }) {
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    const tick = () => setElapsed(Math.max(0, Math.floor((Date.now() - new Date(request.createdAt).getTime()) / 1000)));
    tick();
    const t = setInterval(tick, 1000);
    return () => clearInterval(t);
  }, [request]);
  return (
    <div className="space-y-4">
      <ol className="list-decimal space-y-1 pl-5 leading-6 marker:text-slate-400">
        <li>Copy this command and paste it into Terminal.</li>
        <li>Enter your Mac password when sudo asks. This app never sees it.</li>
        <li>{note}</li>
      </ol>
      <Command command={request.command} wrap />
      <div className="flex items-center justify-between gap-4">
        <span className="tabular-nums">Waiting for results, {fmtElapsed(elapsed)}</span>
        <Button onClick={onCancel}>Cancel</Button>
      </div>
    </div>
  );
}

function fmtElapsed(s: number) {
  const m = Math.floor(s / 60);
  return m ? `${m}m ${String(s % 60).padStart(2, "0")}s` : `${s}s`;
}

function PrivilegedResults({ r, listed }: { r: PrivilegedScanResult; listed: Set<string> }) {
  return (
    <div className="space-y-7">
      <p className={muted}>
        Imported {timeAgo(r.finishedAt)}. nmap ran for {r.durationMs < 60_000 ? "less than a minute" : `${Math.round(r.durationMs / 60_000)} min`}.
        {r.dhcpChecked && " It also checked your whole network for DHCP servers. That result is on the main page."}
      </p>
      <IssueList findings={r.findings.filter((f) => !listed.has(f.id))} />

      <div>
        <SubHeading>Operating system fingerprint</SubHeading>
        {r.os.length === 0 ? (
          <p className="leading-6">No confident match. nmap needs at least one open and one closed TCP port to fingerprint a device.</p>
        ) : (
          <ul className="space-y-3">
            {r.os.map((o) => (
              <li key={o.name}>
                <div className={cx("mb-1.5 flex justify-between gap-4", strong)}>
                  <span>{o.name}</span>
                  <span className="tabular-nums">{o.accuracy}%</span>
                </div>
                <Bar percent={o.accuracy} />
              </li>
            ))}
          </ul>
        )}
      </div>

      <div>
        <SubHeading>Open UDP services (top 100 checked)</SubHeading>
        {r.udp.length === 0 ? (
          <p>None confirmed open.</p>
        ) : (
          <PortTable
            rows={r.udp.map((u) => ({
              port: u.port,
              service: u.service ?? "Unknown",
              detail: (
                <>
                  {[u.product, u.version].filter(Boolean).join(" ")}
                  <ScriptOutput scripts={u.scripts} />
                </>
              ),
            }))}
          />
        )}
        {r.udpOpenFiltered > 0 && (
          <p className={cx("mt-3 leading-6", muted)}>
            {r.udpOpenFiltered} more didn’t reply, so nmap can’t tell whether they’re open or blocked. That’s normal for UDP.
          </p>
        )}
      </div>

      <div>
        <SubHeading>Open TCP ports (top 100 checked)</SubHeading>
        {r.tcp.length === 0 ? <p>None.</p> : <PortTable rows={portRows(r.tcp)} />}
      </div>
    </div>
  );
}
