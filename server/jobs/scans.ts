import { holdNetwork, requireSameNetwork, saveOn } from "../current-network.ts";
import { broadcast, busy, live, publishState, reportProblem } from "../live.ts";
import { note } from "../log.ts";
import { LocalNetworkBlockedError, requireLocalNetwork } from "../scanner/access.ts";
import { deepScan } from "../scanner/deep.ts";
import { currentAddress } from "../scanner/discovery.ts";
import { localNetwork } from "../scanner/network.ts";
import { detectTools } from "../scanner/nmap.ts";
import { runScan } from "../scanner/scan.ts";
import { describeNews, scanDue } from "../schedule.ts";
import { store } from "../store.ts";
import type { Device, Problem, ScanProgress, ScanResult } from "../../shared/types.ts";

/** Notes when a scan starts, reaches each step and ends. Only the step's own name: its message can include addresses. */
function logSteps(name: string) {
  const from = Date.now();
  let step = "";
  note(`${name} started`);
  return {
    at({ phase }: ScanProgress) {
      if (phase !== step) note(`${name}: ${phase}`);
      step = phase;
    },
    ended: (how: "finished" | "stopped") => note(`${name} ${how} after ${Math.round((Date.now() - from) / 1000)} s`),
  };
}

/** A blocked network gets its own message in the dashboard; anything else is reported as an error. */
function scanFailed(problem: Omit<Problem, "message">, err: Error) {
  if (live.closing) return;
  if (err instanceof LocalNetworkBlockedError) {
    live.networkBlocked = true;
    note("macOS is blocking access to the local network");
    return;
  }
  console.error(`${problem.kind} failed:`, err);
  reportProblem({ ...problem, message: err.message });
}

/** Starts a network scan in the background. Returns false if a scan or a test is already running. */
export function startScan(): boolean {
  if (busy()) return false;
  live.scanning = true;
  const log = logSteps("Scan");
  const report = (p: ScanProgress) => {
    log.at(p);
    live.progress = p;
    broadcast("progress", p);
  };
  report({ phase: "start", percent: 0, message: "Starting scan…" });

  const scan = async () => {
    const stayed = await holdNetwork();
    const result = await runScan(report, stayed);
    log.ended("finished");
    live.networkBlocked = false;
    if (!live.desktop || live.closing || !store.settings.notifications) return;
    const name = store.networks.find((n) => n.id === result.networkId)?.name ?? "your network";
    const news = describeNews(store.news(result.networkId), name);
    if (news) live.desktop.onNews(news);
  };
  void scan()
    .catch((err: Error) => {
      log.ended("stopped");
      scanFailed({ kind: "scan" }, err);
    })
    .finally(() => {
      live.scanning = false;
      live.progress = null;
      if (!live.closing) publishState();
    });
  return true;
}

let attemptedAt = 0;
/** Called just after checking the connection. Starts an automatic scan if this Mac is on a network that has them turned on and it's time for one. */
export function scanIfDue() {
  if (busy() || live.closing) return;
  const network = store.connection === "known" ? store.networks.find((n) => n.id === store.currentNetworkId) : undefined;
  if (!network?.autoScanHours) return;
  const scannedAt = Date.parse(store.history.at(-1)?.finishedAt ?? "") || 0;
  if (!scanDue({ hours: network.autoScanHours, scannedAt, attemptedAt, now: Date.now() })) return;
  if (startScan()) attemptedAt = Date.now();
}

/** Looks closely at one device in the background. `scan` is the latest one of the network this Mac is on. */
export function startDeepScan({ networkId, network, devices }: ScanResult, device: Device) {
  const { mac } = device;
  const log = logSteps("Deep scan");
  const report = (progress: ScanProgress) => {
    log.at(progress);
    live.deep = { mac, progress };
    broadcast("deep-progress", live.deep);
  };
  report({ phase: "start", percent: 0, message: "Starting deep scan…" });
  const neighbors = devices.filter((d) => !d.isSelf && !d.isGateway).map((d) => d.ip);
  const overIpv4 = device.openPorts.filter((p) => p.ipv6 !== "only"); // deep scans use IPv4
  const previouslyOpen = [...new Set([...overIpv4, ...(store.deepResults[mac]?.openTcp ?? [])].map((p) => p.port))];

  const scan = async () => {
    await requireSameNetwork(networkId);
    const stayed = await holdNetwork();
    await requireLocalNetwork(neighbors, () => report({ phase: "access", percent: 0, message: "Waiting for you to allow local network access…" }));
    const ip = await currentAddress(mac, device.ip, (await localNetwork()).interface);
    const result = await deepScan({ ...device, ip }, previouslyOpen, network.gateway, store.settings.deviceSeconds, report);
    await stayed();
    if (live.closing) return;
    live.networkBlocked = false;
    await saveOn(networkId, (on) => store.saveDeepResult(on, result));
    log.ended("finished");
    await detectTools();
  };
  void scan()
    .catch((err: Error) => {
      log.ended("stopped");
      scanFailed({ kind: "deep-scan", mac }, err);
    })
    .finally(() => {
      live.deep = null;
      if (!live.closing) publishState();
    });
}
