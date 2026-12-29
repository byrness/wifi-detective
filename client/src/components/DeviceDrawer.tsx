import { useEffect, useRef, useState } from "react";
import { Pencil, X } from "lucide-react";
import { PRESENCE_NOTIFY } from "../../../shared/types.ts";
import type { PresenceNotify, PresenceSettings, DeepScanResult, DeepScanStatus, Device, DeviceKind, Finding, PrivilegedRequest, PrivilegedScanResult, Problem, ToolStatus } from "../../../shared/types.ts";
import { updateDevice, type DevicePatch } from "../api.ts";
import { NOTIFY_LABEL, deviceName, timeAgo } from "../format.ts";
import { linkText } from "../../../shared/signal.ts";
import { DeepScanSection } from "./DeepScanSection.tsx";
import { FindingActions } from "./FindingActions.tsx";
import { KIND_LABEL } from "./icons.tsx";
import { PrivilegedSection } from "./PrivilegedSection.tsx";
import { TimelineSection } from "./TimelineSection.tsx";
import { Button, DrawerSection, ErrorText, Facts, IconButton, IssueList, PortTable, cx, inputCls, linkCls, muted, portRows, rule, strong } from "./ui.tsx";

export function DeviceDrawer({
  device: d,
  findings,
  accepted,
  problem,
  scanId,
  deepStatus,
  deepResult,
  busy,
  tools,
  privRequest,
  privResult,
  onClose,
  onGoToDhcp,
  networkId,
  elsewhere,
  presence,
}: {
  device: Device;
  findings: Finding[];
  accepted: Finding[];
  /** What went wrong with a scan of this device. The page behind says so too, but this panel covers it */
  problem: Problem | null;
  /** The scan being shown, so the timeline follows new ones */
  scanId: string;
  deepStatus: DeepScanStatus | null;
  deepResult: DeepScanResult | null;
  busy: boolean;
  tools: ToolStatus;
  privRequest: PrivilegedRequest | null;
  privResult: PrivilegedScanResult | null;
  onClose: () => void;
  onGoToDhcp: () => void;
  /** Where trust and nicknames are saved, if they're kept separately for each network */
  networkId: string;
  /** The network to join to scan this device, when this Mac isn't on it */
  elsewhere?: string;
  /** How the network notices devices coming and going. Missing where there are no notifications */
  presence?: PresenceSettings;
}) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(d.nickname ?? "");
  const [err, setErr] = useState<string | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);

  // A native modal dialog traps focus, and closes on Escape
  useEffect(() => {
    const el = dialog.current!;
    const opener = document.activeElement as HTMLElement | null;
    if (!el.open) el.showModal();
    document.documentElement.style.overflow = "hidden";
    return () => {
      document.documentElement.style.overflow = "";
      el.close();
      opener?.focus({ preventScroll: true }); // the dialog is already unmounted, so it can't do this itself
    };
  }, []);

  const save = (patch: DevicePatch) => {
    setErr(null);
    return updateDevice(d.mac, { ...patch, networkId }).then(
      () => true,
      (e: Error) => {
        setErr(e.message);
        return false;
      },
    );
  };

  const mono = (v: React.ReactNode) => <span className="font-mono text-[13px]">{v}</span>;
  const model = [d.upnp?.manufacturer, d.upnp?.model].filter(Boolean).join(" ");
  const facts: [string, React.ReactNode][] = [
    ["IP address", mono(d.ip)],
    [
      "MAC address",
      <>
        {mono(d.mac)} {d.randomizedMac && <span className={muted}>(private)</span>}
      </>,
    ],
    ["Manufacturer", d.vendor ?? (d.randomizedMac ? "Hidden by its private MAC address" : "Not registered")],
    ["Hostname", d.hostname ?? "None"],
  ];
  const other6 = d.ipv6?.filter((ip) => ip !== d.ip) ?? [];
  if (other6.length) facts.splice(1, 0, ["IPv6", mono(other6.map((ip) => <span key={ip} className="block break-all">{ip}</span>))]);
  if (d.upnp?.friendlyName) facts.push(["UPnP name", d.upnp.friendlyName]);
  if (model) facts.push(["Model", model]);
  if (d.onvif?.name) facts.push(["ONVIF name", d.onvif.name]);
  if (d.onvif?.model) facts.push(["ONVIF model", d.onvif.model]);
  if (d.osGuess) facts.push(["Likely system", `${d.osGuess}${d.ttl != null && !d.osGuess.includes("TTL") ? ` (TTL ${d.ttl})` : ""}`]);
  if (d.netbiosName) facts.push(["NetBIOS name", d.netbiosName]);
  if (d.snmp) facts.push(["SNMP", d.snmp]);
  if (d.link)
    facts.push([
      "Connection",
      <>
        {linkText(d.link)} {d.link.strength && <span className={muted}>({d.link.estimated ? "estimated from its replies to this Mac" : "how well your router heard it"} {timeAgo(d.lastSeen)})</span>}
      </>,
    ]);
  facts.push(["First seen", `${new Date(d.firstSeen).toLocaleString()} (${timeAgo(d.firstSeen)})`]);
  if (d.offline || d.mayBeOffline) facts.push(["Last seen", `${new Date(d.lastSeen).toLocaleString()} (${timeAgo(d.lastSeen)})`]);
  const listed = new Set([...findings, ...accepted].map((f) => f.id));

  return (
    <dialog
      ref={dialog}
      role="dialog"
      aria-label={deviceName(d)}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => e.target === e.currentTarget && onClose()}
      className="fixed inset-y-0 right-0 left-auto m-0 h-dvh max-h-none w-full max-w-xl overflow-y-auto overscroll-contain bg-white text-slate-600 shadow-2xl backdrop:bg-slate-900/50 dark:bg-slate-900 dark:text-slate-400 dark:ring-1 dark:ring-white/10 dark:backdrop:bg-slate-950/70"
    >
      <div className={cx("sticky top-0 z-10 flex items-start gap-3 border-b bg-white px-5 py-5 sm:px-8 dark:bg-slate-900", rule)}>
        <div className="min-w-0 flex-1">
          {editing ? (
            <form
              className="flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                void save({ nickname: name.trim() || null });
                setEditing(false);
              }}
            >
              <input
                autoFocus
                aria-label="Device name"
                value={name}
                maxLength={64}
                placeholder={deviceName({ ...d, nickname: null })}
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== "Escape") return;
                  e.preventDefault();
                  setName(d.nickname ?? "");
                  setEditing(false);
                }}
                className="min-w-0 flex-1 rounded-lg bg-transparent px-3 text-base text-slate-900 ring-1 ring-slate-300 outline-none focus:ring-2 focus:ring-sky-500 dark:text-white dark:ring-slate-600"
              />
              <Button type="submit" variant="primary">
                Save name
              </Button>
            </form>
          ) : (
            <div className="flex items-center gap-2">
              <h2 className={cx("font-display text-xl tracking-tight break-words", strong)}>
                {deviceName(d)}
              </h2>
              <IconButton onClick={() => setEditing(true)} aria-label="Rename device">
                <Pencil size={15} />
              </IconButton>
            </div>
          )}
          <p className={cx("mt-0.5", muted)}>{d.isSelf ? "This computer" : KIND_LABEL[d.kind]}
            {d.mayBeOffline && ", may be offline"}
            {(d.offline || d.mayBeOffline) && `, last seen ${timeAgo(d.lastSeen)}`}
          </p>
          {d.mayBeOffline && <p className="mt-2">It didn’t reply to the latest scan, but was on the network recently. It may be off, asleep or out of range. Details are from the last time it answered.</p>}
        </div>
        <IconButton onClick={onClose} aria-label="Close">
          <X size={18} />
        </IconButton>
      </div>

      {!d.isSelf && (
        <div className="flex items-center justify-between gap-6 px-5 py-6 sm:px-8">
          <div>
            <p className={cx("font-medium", strong)}>{d.trusted ? "You trust this device" : "Do you recognize this device?"}</p>
            <p className="mt-1">
              {d.trusted ? "It’s marked as one of yours." : "Trust the ones you know, so unfamiliar devices are easier to spot."}
            </p>
          </div>
          <Button variant={d.trusted ? "secondary" : "primary"} onClick={() => save({ trusted: !d.trusted })}>
            {d.trusted ? "Stop trusting" : "Trust"}
          </Button>
        </div>
      )}
      {presence && !d.isSelf && !d.isGateway && <AlertSelect device={d} presence={presence} onSave={save} />}
      {err && (
        <div className="px-5 pb-6 sm:px-8">
          <ErrorText>{err}</ErrorText>
        </div>
      )}

      {findings.length > 0 && (
        <DrawerSection title="Issues">
          <IssueList findings={findings} actions={(f) => <FindingActions finding={f} networkId={networkId} />} />
        </DrawerSection>
      )}
      {accepted.length > 0 && (
        <DrawerSection title="Accepted">
          <IssueList findings={accepted} actions={(f) => <FindingActions finding={f} networkId={networkId} />} />
        </DrawerSection>
      )}

      <DrawerSection title="Identity">
        <Facts rows={facts} />
        {!d.isSelf && <KindSelect device={d} onSave={save} />}
        <Note key={d.note ?? ""} note={d.note ?? ""} onSave={save} />
      </DrawerSection>

      <DrawerSection title="Open ports">
        {d.isSelf ? (
          <p>Scans skip this computer.</p>
        ) : d.openPorts.length === 0 ? (
          <p>No common service ports are open.</p>
        ) : (
          <PortTable rows={portRows(d.openPorts)} />
        )}
        {d.mdnsServices.length > 0 && (
          <div>
            <h4 className={cx("mb-1 font-medium", strong)}>Advertised over Bonjour</h4>
            <p className="font-mono text-[13px] leading-6 break-words">{d.mdnsServices.join(", ")}</p>
          </div>
        )}
      </DrawerSection>

      <TimelineSection device={d} networkId={networkId} scanId={scanId} />

      {!d.isSelf && <DeepScanSection problem={problem?.kind === "deep-scan" ? problem.message : null} device={d} listed={listed} status={deepStatus} result={deepResult} busy={busy} tools={tools} elsewhere={elsewhere} />}
      {!d.isSelf && tools.nmap.installed && (
        <PrivilegedSection
          device={d}
          listed={listed}
          request={privRequest}
          result={privResult}
          onGoToDhcp={onGoToDhcp}
          problem={problem?.kind === "command" ? problem.message : null}
          elsewhere={elsewhere}
        />
      )}
    </dialog>
  );
}

type Save = (patch: DevicePatch) => Promise<boolean>;

/** When to say that this device came or went. */
function AlertSelect({ device: d, presence, onSave }: { device: Device; presence: PresenceSettings; onSave: Save }) {
  const inherited = d.trusted ? "off" : presence.notify;
  const on = (d.notify ?? inherited) !== "off";
  return (
    <div className="px-5 pb-6 sm:px-8">
      <label className="flex items-center justify-between gap-6">
        <span className={cx("font-medium", strong)}>Notify me when this device</span>
        <select value={d.notify ?? ""} onChange={(e) => onSave({ notify: (e.target.value || null) as PresenceNotify | null })} className={inputCls}>
          <option value="">{NOTIFY_LABEL[inherited]} (from Settings)</option>
          {PRESENCE_NOTIFY.map((n) => (
            <option key={n} value={n}>
              {NOTIFY_LABEL[n]}
            </option>
          ))}
        </select>
      </label>
      <p className={cx("mt-2", muted)}>
        {on && !presence.minutes
          ? "Alerts are paused, because checking who’s here is off for this network in Settings."
          : on
            ? `Your Mac checks who’s here every ${presence.minutes === 1 ? "minute" : `${presence.minutes} minutes`} while it’s awake and on this network.`
            : presence.minutes
              ? "Its visits are still listed in the timeline below."
              : "Turning this on also starts checking who’s here every 2 minutes."}
      </p>
    </div>
  );
}

/** Corrects a type that was detected wrongly. */
function KindSelect({ device: d, onSave }: { device: Device; onSave: Save }) {
  const detected = d.autoKind ?? d.kind;
  const chosen = d.kind !== detected;
  return (
    <div>
      <label className="grid grid-cols-[8.5rem_minmax(0,1fr)] items-center gap-4">
        <span className={muted}>Type</span>
        <select value={d.kind} onChange={(e) => onSave({ kind: e.target.value === detected ? null : (e.target.value as DeviceKind) })} className={inputCls}>
          {(Object.keys(KIND_LABEL) as DeviceKind[]).map((k) => (
            <option key={k} value={k}>
              {KIND_LABEL[k]}
              {k === detected && " (detected)"}
            </option>
          ))}
        </select>
      </label>
      {chosen && (
        <p className="mt-2 pl-[9.5rem]">
          You chose this.{" "}
          <button type="button" className={linkCls} onClick={() => onSave({ kind: null })}>
            Use the detected type
          </button>
        </p>
      )}
    </div>
  );
}

function Note({ note, onSave }: { note: string; onSave: Save }) {
  const [text, setText] = useState(note);
  const changed = text.trim() !== note;
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void onSave({ note: text.trim() || null });
      }}
    >
      <label>
        <span className={cx("mb-1 block", muted)}>Note</span>
        <textarea
          rows={2}
          maxLength={1000}
          value={text}
          placeholder="Where it is, who it belongs to, what it’s for"
          onChange={(e) => setText(e.target.value)}
          className={cx("block w-full", inputCls)}
        />
      </label>
      {changed && (
        <div className="mt-2 flex gap-2">
          <Button type="submit" variant="primary">
            Save note
          </Button>
          <Button onClick={() => setText(note)}>Cancel</Button>
        </div>
      )}
    </form>
  );
}
