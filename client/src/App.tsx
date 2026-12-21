import { useEffect, useMemo, useState } from "react";
import type { DeviceKind } from "../../shared/types.ts";
import { startScan, useAppState } from "./api.ts";
import { DeviceDrawer } from "./components/DeviceDrawer.tsx";
import { DevicesPanel, type DeviceFilter } from "./components/DevicesPanel.tsx";
import { FindingsPanel } from "./components/FindingsPanel.tsx";
import { Header } from "./components/Header.tsx";
import { HistoryChart } from "./components/HistoryChart.tsx";
import { DhcpPanel, NetworkPanel } from "./components/NetworkPanel.tsx";
import { Sidebar, ViewTabs } from "./components/Sidebar.tsx";
import { StatusBar, Summary } from "./components/Summary.tsx";
import { cx, muted, rule } from "./components/ui.tsx";
import { goTo, useView } from "./views.ts";

export function App() {
  const view = useView();
  const { state, progress, error, connected, setError } = useAppState();
  const [selectedMac, setSelectedMac] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<DeviceKind | null>(null);
  const [filter, setFilter] = useState<DeviceFilter>("all");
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
    setQuery(q);
    if (q) goTo("devices");
  };
  const showAllDevices = () => {
    setQuery("");
    setKind(null);
    setFilter("all");
  };
  // Devices always opens with the full list
  useEffect(() => {
    if (view !== "devices") showAllDevices();
  }, [view]);

  const status = { scan, blocked: !!state?.networkBlocked, scanning, busy, connected, progress, error, onScan };

  return (
    <div className="flex min-h-screen flex-col">
      <Header connected={connected || !state} query={query} onQuery={onQuery} searchable={!!scan} />

      {!state ? (
        <p role="status" className="px-4 py-32 text-center text-base">
          Connecting to the scanner…
        </p>
      ) : !scan ? (
        <main className="mx-auto w-full max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
          <Summary {...status} issues={0} risky={risky} onSelect={setSelectedMac} />
        </main>
      ) : (
        <>
          <ViewTabs view={view} onDevices={showAllDevices} />
          <div className="mx-auto flex w-full max-w-7xl flex-1 px-4 sm:px-6 lg:px-8">
            <Sidebar view={view} onDevices={showAllDevices} devices={scan.devices} kind={kind} onKind={setKind} />
            <main className={cx("min-w-0 flex-1 py-6 lg:ml-10 lg:border-l lg:py-10 lg:pl-12", rule)}>
              {view === "overview" ? (
                <>
                  <Summary {...status} issues={actionable.length} risky={risky} onSelect={setSelectedMac} />
                  <p className={cx("mt-8", muted)}>Wi-Fi Detective only listens on this computer, and your scan data stays here.</p>
                </>
              ) : (
                <StatusBar {...status} scan={scan} />
              )}
              {view === "findings" && (
                <FindingsPanel findings={scan.findings} resolved={scan.resolvedFindings ?? []} devices={scan.devices} onSelectDevice={setSelectedMac} />
              )}
              {view === "devices" && (
                <DevicesPanel
                  devices={scan.devices}
                  risky={risky}
                  query={query}
                  kind={kind}
                  onKind={setKind}
                  filter={filter}
                  onFilter={setFilter}
                  onClear={showAllDevices}
                  onSelect={setSelectedMac}
                />
              )}
              {view === "network" && <NetworkPanel net={scan.network} />}
              {view === "dhcp" && (
                <DhcpPanel
                  dhcp={state.dhcp}
                  request={state.networkCheckRequest}
                  gateway={scan.network.gateway}
                  nmapInstalled={state.tools.nmap.installed}
                />
              )}
              {view === "history" && <HistoryChart history={state.history} />}
            </main>
          </div>
        </>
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
          onGoToDhcp={() => {
            setSelectedMac(null);
            goTo("dhcp");
          }}
        />
      )}
    </div>
  );
}
