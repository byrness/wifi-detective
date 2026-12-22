import { useEffect, useRef, useState } from "react";
import { Pencil, X } from "lucide-react";
import type { DeepScanResult, DeepScanStatus, Device, Finding, PrivilegedRequest, PrivilegedScanResult, ToolStatus } from "../../../shared/types.ts";
import { updateDevice } from "../api.ts";
import { deviceName, timeAgo } from "../format.ts";
import { DeepScanSection } from "./DeepScanSection.tsx";
import { KIND_LABEL } from "./icons.tsx";
import { PrivilegedSection } from "./PrivilegedSection.tsx";
import { Button, ErrorText, Facts, IconButton, IssueList, PortTable, cx, muted, portRows, rule, strong } from "./ui.tsx";

export function DrawerSection({ title, action, children }: { title: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className={cx("space-y-4 border-t px-5 py-7 sm:px-8", rule)}>
      <div className="flex min-h-9 items-center justify-between gap-4">
        <h3 className={cx("font-display text-lg tracking-tight", strong)}>{title}</h3>
        {action}
      </div>
      {children}
    </section>
  );
}

export function DeviceDrawer({
  device: d,
  findings,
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
}: {
  device: Device;
  findings: Finding[];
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

  const save = (patch: Parameters<typeof updateDevice>[1]) => {
    setErr(null);
    return updateDevice(d.mac, { ...patch, networkId }).catch((e: Error) => setErr(e.message));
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
  if (d.upnp?.friendlyName) facts.push(["UPnP name", d.upnp.friendlyName]);
  if (model) facts.push(["Model", model]);
  if (d.osGuess) facts.push(["Likely system", `${d.osGuess}${d.ttl != null && !d.osGuess.includes("TTL") ? ` (TTL ${d.ttl})` : ""}`]);
  if (d.netbiosName) facts.push(["NetBIOS name", d.netbiosName]);
  if (d.snmp) facts.push(["SNMP", d.snmp]);
  facts.push(["First seen", `${new Date(d.firstSeen).toLocaleString()} (${timeAgo(d.firstSeen)})`]);

  return (
    <dialog
      ref={dialog}
      role="dialog"
      aria-labelledby="device-name"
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
                save({ nickname: name.trim() || null });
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
              <h2 id="device-name" className={cx("font-display text-xl tracking-tight break-words", strong)}>
                {deviceName(d)}
              </h2>
              <IconButton onClick={() => setEditing(true)} aria-label="Rename device">
                <Pencil size={15} />
              </IconButton>
            </div>
          )}
          <p className={cx("mt-0.5", muted)}>{d.isSelf ? "This computer" : KIND_LABEL[d.kind]}</p>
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
      {err && (
        <div className="px-5 pb-6 sm:px-8">
          <ErrorText>{err}</ErrorText>
        </div>
      )}

      {findings.length > 0 && (
        <DrawerSection title="Issues">
          <IssueList findings={findings} />
        </DrawerSection>
      )}

      <DrawerSection title="Identity">
        <Facts rows={facts} />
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

      {!d.isSelf && <DeepScanSection device={d} status={deepStatus} result={deepResult} busy={busy} tools={tools} elsewhere={elsewhere} />}
      {!d.isSelf && tools.nmap.installed && (
        <PrivilegedSection
          device={d}
          request={privRequest}
          result={privResult}
          onGoToDhcp={onGoToDhcp}
          elsewhere={elsewhere}
        />
      )}
    </dialog>
  );
}
