import { useMemo, useState } from "react";
import type { DeviceKind } from "../../shared/types.ts";
import { startScan, useAppState } from "./api.ts";
import { DeviceDrawer } from "./components/DeviceDrawer.tsx";
import { DevicesPanel } from "./components/DevicesPanel.tsx";
import { FindingsPanel } from "./components/FindingsPanel.tsx";
import { Header } from "./components/Header.tsx";
import { HistoryChart } from "./components/HistoryChart.tsx";
import { DhcpPanel, NetworkPanel } from "./components/NetworkPanel.tsx";
import { Sidebar } from "./components/Sidebar.tsx";
import { Summary } from "./components/Summary.tsx";
import { cx, muted, rule } from "./components/ui.tsx";

export function App() {
  const { state, progress, error, connected, setError } = useAppState();
  const [selectedMac, setSelectedMac] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<DeviceKind | null>(null);
  const scan = state?.lastScan ?? null;
  const scanning = state?.scanning ?? false;
  const busy = scanning || !!state?.deepScan;

  const actionable = useMemo(() => (scan?.findings ?? []).filter((f) => ["critical", "high", "medium"].includes(f.severity)), [scan]);
  const risky = useMemo(() => new Set(actionable.map((f) => f.deviceMac).filter(Boolean)), [actionable]);
  const selected = scan?.devices.find((d) => d.mac === selectedMac);

  const onScan = () => {
    setError(null);
    startScan().catch((e: Error) => setError(e.message));
  };
  const onQuery = (q: string) => {
    if (q && !query) document.getElementById("devices")?.scrollIntoView();
    setQuery(q);
  };

  return (
    <div id="top" className="flex min-h-screen flex-col">
      <Header connected={connected || !state} query={query} onQuery={onQuery} searchable={!!scan} />

      {!state ? (
        <p role="status" className="px-4 py-32 text-center text-base">
          Connecting to the scanner…
        </p>
      ) : (
        <Summary
          scan={scan}
          issues={actionable.length}
          risky={risky}
          blocked={state.networkBlocked}
          scanning={scanning}
          busy={busy}
          connected={connected}
          progress={progress}
          error={error}
          onScan={onScan}
          onSelect={setSelectedMac}
        />
      )}

      {state && scan && (
        <div className="mx-auto flex w-full max-w-7xl flex-1 px-4 sm:px-6 lg:px-8">
          <Sidebar devices={scan.devices} kind={kind} onKind={setKind} />
          <main className={cx("min-w-0 flex-1 py-14 lg:ml-10 lg:border-l lg:pl-12", rule)}>
            <FindingsPanel findings={scan.findings} resolved={scan.resolvedFindings ?? []} devices={scan.devices} onSelectDevice={setSelectedMac} />
            <DevicesPanel
              devices={scan.devices}
              risky={risky}
              query={query}
              kind={kind}
              onClear={() => {
                setQuery("");
                setKind(null);
              }}
              onSelect={setSelectedMac}
            />
            <NetworkPanel net={scan.network} />
            <DhcpPanel
              dhcp={state.dhcp}
              request={state.networkCheckRequest}
              gateway={scan.network.gateway}
              nmapInstalled={state.tools.nmap.installed}
            />
            <HistoryChart history={state.history} />
            <p className={cx("border-t pt-8", rule, muted)}>
              Wi-Fi Detective only listens on this computer, and your scan data stays here.
            </p>
          </main>
        </div>
      )}

      {selected && state && scan && (
        <DeviceDrawer
          key={selected.mac}
          device={selected}
          findings={scan.findings.filter((f) => f.deviceMac === selected.mac)}
          deepStatus={state.deepScan}
          deepResult={state.deepResults[selected.mac] ?? null}
          busy={busy}
          tools={state.tools}
          privRequest={state.privilegedRequests[selected.mac] ?? null}
          privResult={state.privilegedResults[selected.mac] ?? null}
          onClose={() => setSelectedMac(null)}
        />
      )}
    </div>
  );
}
