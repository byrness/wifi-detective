import { Check } from "lucide-react";
import type { Device, DeviceKind } from "../../../shared/types.ts";
import { hasWeakSignal, linkText } from "../../../shared/signal.ts";
import { deviceName, shortVendor, timeAgo } from "../format.ts";
import { KIND_LABEL, KindIcon } from "./icons.tsx";
import { kindCounts } from "./Sidebar.tsx";
import { FilterTabs, Section, cx, linkCls, muted, rule, strong } from "./ui.tsx";

export type DeviceFilter = "all" | "untrusted" | "new" | "risky" | "weak" | "offline";

export function DevicesPanel({
  devices: online,
  offline,
  risky,
  query,
  kind,
  onKind,
  filter: chosen,
  onFilter,
  onClear,
  onSelect,
}: {
  devices: Device[];
  /** Seen before, but not in the latest scan */
  offline: Device[];
  risky: Set<string | undefined>;
  query: string;
  kind: DeviceKind | null;
  onKind: (k: DeviceKind | null) => void;
  filter: DeviceFilter;
  onFilter: (f: DeviceFilter) => void;
  onClear: () => void;
  onSelect: (mac: string) => void;
}) {
  const q = query.trim().toLowerCase();

  const devices = [...online, ...offline];
  const hasSignals = online.some((d) => d.link?.strength);
  // The latest scan may have no signals to filter by
  const filter = chosen === "weak" && !hasSignals ? "all" : chosen;
  const matching = devices.filter((d) => {
    if (kind && d.kind !== kind) return false;
    return !q || [deviceName(d), d.ip, d.mac, d.vendor, d.hostname, KIND_LABEL[d.kind]].join(" ").toLowerCase().includes(q);
  });
  const is: Record<DeviceFilter, (d: Device) => boolean> = {
    all: (d) => !d.offline,
    untrusted: (d) => !d.offline && !d.trusted,
    new: (d) => d.isNew,
    risky: (d) => risky.has(d.mac),
    weak: hasWeakSignal,
    offline: (d) => !!d.offline,
  };
  const shown = matching.filter(is[filter]);
  const tab = (key: DeviceFilter, label: string) => ({ key, label, count: matching.filter(is[key]).length });

  return (
    <Section
      id="devices"
      title="Devices"
      aside={
        <FilterTabs
          label="Filter devices"
          value={filter}
          onChange={onFilter}
          tabs={[tab("all", "Online"), tab("untrusted", "Not trusted"), tab("new", "New"), tab("risky", "With issues"), ...(hasSignals ? [tab("weak", online.some((d) => d.link?.estimated) ? "Poor connection" : "Weak signal")] : []), ...(offline.length ? [tab("offline", "Offline")] : [])]}
        />
      }
    >
      <label className="mb-5 flex items-center gap-3 lg:hidden">
        Device type
        <select
          value={kind ?? ""}
          onChange={(e) => onKind((e.target.value || null) as DeviceKind | null)}
          className="rounded-lg bg-white px-3 py-2 text-base text-slate-900 ring-1 ring-slate-300 sm:text-sm dark:bg-slate-800 dark:text-white dark:ring-slate-600"
        >
          <option value="">All devices ({online.length})</option>
          {kindCounts(online, kind).map(({ k, count }) => (
            <option key={k} value={k}>
              {KIND_LABEL[k]} ({count})
            </option>
          ))}
        </select>
      </label>
      {(q || kind) && (
        <p className="mb-4">
          Showing {kind ? KIND_LABEL[kind].toLowerCase() : "devices"}
          {q && <> matching “{query.trim()}”</>}.{" "}
          <button type="button" className={linkCls} onClick={onClear}>
            Show all devices
          </button>
        </p>
      )}
      {filter === "offline" && (
        <p className="mb-4 max-w-2xl">These have been on this network before but didn’t answer the latest scan. Details are from the last scan that found them.</p>
      )}
      {shown.length === 0 ? (
        <p>No devices match.</p>
      ) : (
        <ul className={cx("divide-y divide-slate-200 border-y dark:divide-slate-800", rule)}>
          {shown.map((d) => (
            <li key={d.mac}>
              <button
                type="button"
                onClick={() => onSelect(d.mac)}
                className="grid w-full grid-cols-[1.25rem_minmax(0,1fr)_auto] items-center gap-x-4 py-3.5 text-left hover:bg-slate-50 sm:grid-cols-[1.25rem_minmax(0,1fr)_9rem_6.5rem] xl:grid-cols-[1.25rem_minmax(0,1fr)_9rem_10rem_6.5rem] dark:hover:bg-slate-800/40"
              >
                <span className="text-slate-400 dark:text-slate-500" title={KIND_LABEL[d.kind]}>
                  <KindIcon kind={d.kind} size={20} />
                </span>
                <span className="min-w-0">
                  <span className={cx("block truncate font-medium", strong)}>{deviceName(d)}</span>
                  <span className={cx("flex gap-x-1.5", muted)}>
                    <span className="truncate">
                      {d.isSelf
                        ? "This computer"
                        : d.isGateway
                          ? "Your router"
                          : (shortVendor(d.vendor) ?? (d.randomizedMac ? "Private MAC address" : "Unknown manufacturer"))}
                    </span>
                    {d.mayBeOffline && <span className="shrink-0">· Didn’t reply, may be offline</span>}
                    {d.link && !d.offline && (
                      <span className={cx("shrink-0", hasWeakSignal(d) && "text-amber-700 dark:text-amber-400")}>· {linkText(d.link)}</span>
                    )}
                  </span>
                  <span className={cx("block font-mono text-[13px] sm:hidden", muted)}>{d.ip}</span>
                </span>
                <span className="hidden font-mono text-[13px] sm:block">{d.ip}</span>
                <span className={cx("hidden truncate xl:block", muted)} title={d.openPorts.map((p) => `${p.port} ${p.service}`).join(", ")}>
                  {d.openPorts.length === 0
                    ? ""
                    : `Port${d.openPorts.length > 1 ? "s" : ""} ${d.openPorts
                        .slice(0, 3)
                        .map((p) => p.port)
                        .join(", ")}${d.openPorts.length > 3 ? ` +${d.openPorts.length - 3}` : ""}`}
                </span>
                <Status d={d} risky={risky.has(d.mac)} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

function Status({ d, risky }: { d: Device; risky: boolean }) {
  if (d.offline)
    return (
      <span className={d.isNew ? "font-medium text-sky-700 dark:text-sky-400" : muted}>
        {d.isNew ? "New, " : ""}
        {timeAgo(d.lastSeen)}
      </span>
    );
  if (risky) return <span className="font-medium text-amber-700 dark:text-amber-400">Has an issue</span>;
  if (d.isNew && !d.isSelf) return <span className="font-medium text-sky-700 dark:text-sky-400">New</span>;
  if (d.trusted)
    return (
      <span className="inline-flex items-center gap-1.5">
        <Check size={14} className="text-sky-600 dark:text-sky-400" aria-hidden /> Trusted
      </span>
    );
  return <span className={muted}>Not trusted</span>;
}
