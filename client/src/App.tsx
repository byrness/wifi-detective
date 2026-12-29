import { useEffect, useMemo, useState } from "react";
import type { DeviceKind } from "../../shared/types.ts";
import { startScan, useAppState, useNetworkView } from "./api.ts";
import { DeviceDrawer } from "./components/DeviceDrawer.tsx";
import { DevicesPanel, type DeviceFilter } from "./components/DevicesPanel.tsx";
import { FindingsPanel } from "./components/FindingsPanel.tsx";
import { Header } from "./components/Header.tsx";
import { ReportCard } from "./components/ReportCard.tsx";
import { HealthPanel } from "./components/HealthPanel.tsx";
import { HistoryChart } from "./components/HistoryChart.tsx";
import { DhcpPanel, NetworkPanel } from "./components/NetworkPanel.tsx";
import { NetworkBar } from "./components/NetworkBar.tsx";
import { SettingsPanel } from "./components/SettingsPanel.tsx";
import { Sidebar, ViewTabs } from "./components/Sidebar.tsx";
import { ProblemNotice, StatusBar, Summary } from "./components/Summary.tsx";
import { UpdateBanner } from "./components/Updates.tsx";
import { Button, cx, ErrorText, muted, rule, strong } from "./components/ui.tsx";
import { goTo, useLinkedDevice, useView, VIEWS } from "./views.ts";
import { routerPage } from "../../shared/router.ts";

const VPN_ON: [string, string] = [
  "A VPN is on",
  "It carries this Mac’s traffic past your own network, so a scan couldn’t check the devices around you. Turn the VPN off to scan. Results from networks you’ve scanned are still here.",
];

export function App() {
  const view = useView();
  const { state, progress, problem, connected, locked, setProblem } = useAppState();
  const [selectedMac, setSelectedMac] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<DeviceKind | null>(null);
  const [filter, setFilter] = useState<DeviceFilter>("all");
  // Another network's results can be shown; scans always run on the one this Mac is connected to
  const [shownId, setShownId] = useState<string | null>(null);
  const current = state?.currentNetworkId ?? null;
  const elsewhere = !!shownId && shownId !== current && !!state?.networks.some((n) => n.id === shownId);
  const other = useNetworkView(elsewhere ? shownId : null, state);
  const shown = elsewhere ? other.view : state;
  // What to join to scan the network being shown: its name, plus its Wi-Fi names when they differ
  const shownNetwork = state?.networks.find((n) => n.id === shownId);
  const joinName =
    elsewhere && shownNetwork
      ? shownNetwork.wifiNames.length && !shownNetwork.wifiNames.includes(shownNetwork.name)
        ? `${shownNetwork.name} (Wi-Fi ${shownNetwork.wifiNames.join(" or ")})`
        : shownNetwork.name
      : undefined;
  const scan = shown?.lastScan ?? null;
  const scanning = state?.scanning ?? false;
  const healthTest = state?.healthTest ?? null;
  const busy = scanning || !!healthTest || !!state?.deepScan;

  const vpn = state?.connection === "vpn";
  /** Nothing here can be scanned or tested now */
  const offline = vpn || state?.connection === "offline";
  // Switching networks shows the new one, whatever was picked before
  useEffect(() => setShownId(null), [current, state?.connection]);

  const actionable = useMemo(() => (scan?.findings ?? []).filter((f) => ["critical", "high", "medium"].includes(f.severity)), [scan]);
  const risky = useMemo(() => new Set(actionable.map((f) => f.deviceMac).filter(Boolean)), [actionable]);
  const selected = scan && [...scan.devices, ...scan.offlineDevices].find((d) => d.mac === selectedMac);

  useLinkedDevice((mac) => {
    setShownId(null); // alerts are always about the network this Mac is on
    setSelectedMac(mac);
  });

  const onScan = () => {
    setProblem(null);
    setShownId(null);
    startScan().catch((e: Error) => setProblem({ kind: "scan", message: e.message }));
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

  const status = { elsewhere, offline, scan: state?.lastScan ?? null, blocked: !!state?.networkBlocked, scanning, busy, healthTest, connected, progress, onScan };
  const heading = <h1 className="sr-only">{VIEWS.find(([id]) => id === view)![1]}</h1>;
  const notice = problem && <ProblemNotice problem={problem} onDismiss={() => setProblem(null)} />;

  return (
    <div className="flex min-h-screen flex-col">
      <Header connected={connected || !state} query={query} onQuery={onQuery} searchable={!!scan} />
      {state?.desktop?.update && <UpdateBanner update={state.desktop.update} busy={busy} />}

      {locked && !state ? (
        <main className="mx-auto max-w-xl px-4 py-24 leading-7">
          <h1 className={cx("mb-3 font-display text-2xl tracking-tight", strong)}>Open the dashboard from Terminal</h1>
          <p>
            Your scans are private, so this browser needs a key to see them. Use the link Wi-Fi Detective shows in Terminal when it starts. You only need it
            once in each browser.
          </p>
        </main>
      ) : !state ? (
        <p role="status" className="px-4 py-32 text-center text-base">
          Connecting to the scanner…
        </p>
      ) : !scan && !elsewhere && state.networks.length === 0 ? (
        <main className="mx-auto w-full max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
          {heading}
          {notice}
          <Summary {...status} issues={0} risky={risky} onSelect={setSelectedMac} empty={vpn ? VPN_ON : undefined} />
        </main>
      ) : (
        <>
          <ViewTabs view={view} onDevices={showAllDevices} />
          <div className="mx-auto flex w-full max-w-7xl flex-1 px-4 sm:px-6 lg:px-8">
            <Sidebar view={view} onDevices={showAllDevices} devices={scan?.devices ?? []} kind={kind} onKind={setKind} />
            <main className={cx("min-w-0 flex-1 py-6 lg:ml-10 lg:border-l lg:py-10 lg:pl-12", rule)}>
              {heading}
              {notice}
              {view !== "settings" && (
                <NetworkBar
                  networks={state.networks}
                  current={current}
                  connection={state.connection}
                  shown={elsewhere ? shownId! : current}
                  onShow={setShownId}
                />
              )}
              {view === "settings" ? null : elsewhere && !shown ? (
                other.failed ? (
                  <div className="space-y-4 py-16 text-center">
                    <ErrorText>Couldn’t load this network’s scans.</ErrorText>
                    <Button onClick={other.retry}>Try again</Button>
                  </div>
                ) : (
                  <p role="status" className="py-16 text-center">
                    Loading…
                  </p>
                )
              ) : !scan ? (
                <Summary
                  {...status}
                  issues={0}
                  risky={risky}
                  onSelect={setSelectedMac}
                  empty={
                    vpn
                      ? VPN_ON
                      : offline
                        ? ["Not connected to a network", "Connect to a network to scan it. Results from your other networks are in the list above."]
                        : [
                          "This network hasn’t been scanned yet",
                          "Your Mac is on a network Wi-Fi Detective hasn’t seen before. Scanning it starts its own history. Results from your other networks are in the list above.",
                        ]
                  }
                />
              ) : view === "overview" ? (
                <>
                  <Summary {...status} scan={scan} issues={actionable.length} risky={risky} onSelect={setSelectedMac} />
                  <ReportCard networkId={scan.networkId} />
                  <p className={cx("mt-8", muted)}>Wi-Fi Detective only listens on this computer, and your scan data stays here.</p>
                </>
              ) : view === "health" ? null : (
                <StatusBar {...status} scan={scan} />
              )}
              {view === "settings" && <SettingsPanel state={state} busy={busy} onForgot={(id) => id === shownId && setShownId(null)} />}
              {scan && shown && view === "findings" && (
                <FindingsPanel
                  findings={scan.findings}
                  accepted={scan.acceptedFindings}
                  resolved={scan.resolvedFindings}
                  devices={[...scan.devices, ...scan.offlineDevices]}
                  networkId={scan.networkId}
                  onSelectDevice={setSelectedMac}
                />
              )}
              {scan && shown && view === "devices" && (
                <DevicesPanel
                  devices={scan.devices}
                  offline={scan.offlineDevices}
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
              {scan && shown && view === "network" && <NetworkPanel net={scan.network} devices={scan.devices} routerPage={elsewhere || offline ? null : routerPage(scan)} onSelect={setSelectedMac} />}
              {scan && shown && view === "health" && (
                <HealthPanel
                  key={scan.networkId}
                  networkId={scan.networkId}
                  scan={scan}
                  state={state}
                  busy={busy}
                  offline={offline}
                  elsewhere={joinName}
                  onSelect={setSelectedMac}
                  onShowWeak={() => {
                    showAllDevices();
                    setFilter("weak");
                    goTo("devices");
                  }}
                />
              )}
              {scan && shown && view === "dhcp" && (
                <DhcpPanel
                  dhcp={shown.dhcp}
                  request={elsewhere ? null : state.networkCheckRequest}
                  gateway={scan.network.gateway}
                  nmapInstalled={state.tools.nmap.installed}
                  elsewhere={joinName}
                />
              )}
              {scan && shown && view === "history" && (
                <HistoryChart
                  history={shown.history}
                  network={state.networks.find((n) => n.id === (elsewhere ? shownId : current))}
                  onDeleted={() => setShownId(null)}
                />
              )}
            </main>
          </div>
        </>
      )}

      {selected && state && scan && shown && (
        <DeviceDrawer
          key={selected.mac}
          device={selected}
          findings={scan.findings.filter((f) => f.deviceMac === selected.mac)}
          accepted={scan.acceptedFindings.filter((f) => f.deviceMac === selected.mac)}
          scanId={scan.id}
          problem={problem?.mac === selected.mac ? problem : null}
          deepStatus={state.deepScan}
          deepResult={shown.deepResults[selected.mac] ?? null}
          busy={busy}
          tools={state.tools}
          privRequest={elsewhere ? null : (state.privilegedRequests[selected.mac] ?? null)}
          privResult={shown.privilegedResults[selected.mac] ?? null}
          networkId={scan.networkId}
          elsewhere={joinName}
          presence={state.desktop ? state.networks.find((n) => n.id === scan.networkId)?.presence : undefined}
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
