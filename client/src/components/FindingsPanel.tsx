import { useState } from "react";
import { ChevronDown } from "lucide-react";
import type { Device, Finding, Severity } from "../../../shared/types.ts";
import { SEVERITY_LABEL, deviceName } from "../format.ts";
import { FindingActions } from "./FindingActions.tsx";
import { FilterTabs, FindingText, Section, SeverityLabel, cx, linkCls, rule, strong } from "./ui.tsx";

const SEVERITIES: Severity[] = ["critical", "high", "medium", "low", "info"];

export function FindingsPanel({
  findings,
  accepted,
  resolved,
  devices,
  networkId,
  onSelectDevice,
}: {
  findings: Finding[];
  accepted: Finding[];
  networkId: string;
  resolved: Finding[];
  devices: Device[];
  onSelectDevice: (mac: string) => void;
}) {
  const [filter, setFilter] = useState<Severity | "all">("all");
  const present = SEVERITIES.map((s) => ({ key: s, label: SEVERITY_LABEL[s], count: findings.filter((f) => f.severity === s).length })).filter(
    (t) => t.count > 0,
  );
  const active = present.some((t) => t.key === filter) ? filter : "all";
  const shown = findings.filter((f) => active === "all" || f.severity === active);

  const row = (f: Finding) => {
    const dev = f.deviceMac ? devices.find((d) => d.mac === f.deviceMac) : undefined;
    return (
      <li key={f.id}>
        <details className="group">
          <summary className="flex list-none items-center gap-4 py-4 [&::-webkit-details-marker]:hidden">
            <SeverityLabel severity={f.severity} />
            <span className={cx("min-w-0 flex-1 font-medium", strong)}>{f.title}</span>
            {f.isNew && <span className="text-sky-700 dark:text-sky-400">New</span>}
            <ChevronDown size={16} className="shrink-0 text-slate-400 group-open:rotate-180" aria-hidden />
          </summary>
          <div className="pb-6 sm:pl-24">
            <FindingText finding={f} />
            {dev && (
              <button type="button" className={cx("mt-3", linkCls)} onClick={() => onSelectDevice(dev.mac)}>
                Open {deviceName(dev)}
              </button>
            )}
            <FindingActions finding={f} networkId={networkId} />
          </div>
        </details>
      </li>
    );
  };

  return (
    <Section
      id="findings"
      title="Findings"
      aside={
        present.length > 1 && (
          <FilterTabs
            label="Filter findings by severity"
            value={active}
            onChange={setFilter}
            tabs={[{ key: "all" as Severity | "all", label: "All", count: findings.length }, ...present]}
          />
        )
      }
    >
      {shown.length === 0 ? (
        <p>No risky services or suspicious devices found.</p>
      ) : (
        <ul className={cx("divide-y divide-slate-200 border-y dark:divide-slate-800", rule)}>{shown.map(row)}</ul>
      )}
      {accepted.length > 0 && (
        <details className="mt-5">
          <summary className={linkCls}>{accepted.length} accepted, not counted in your score</summary>
          <ul className={cx("mt-3 divide-y divide-slate-200 border-y dark:divide-slate-800", rule)}>{accepted.map(row)}</ul>
        </details>
      )}
      {resolved.length > 0 && (
        <details className="mt-5">
          <summary className={linkCls}>{resolved.length} resolved since the previous scan</summary>
          <ul className="mt-3 space-y-2">
            {resolved.map((f) => (
              <li key={f.id} className="flex gap-4">
                <SeverityLabel severity={f.severity} />
                <span className="line-through">{f.title}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </Section>
  );
}
