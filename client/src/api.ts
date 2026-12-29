import { useEffect, useState } from "react";
import type { AppState, AutoScanHours, DeviceKind, DeviceTimeline, HealthHours, LocationAccess, NetworkHealth, PresenceNotify, PresenceSettings, UsageHistory, NetworkView, Problem, RouterCertificate, ScanProgress, Settings } from "../../shared/types.ts";

export function useAppState() {
  const [state, setState] = useState<AppState | null>(null);
  const [progress, setProgress] = useState<ScanProgress | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [connected, setConnected] = useState(false);
  /** The server wants its key, which this browser doesn't have */
  const [locked, setLocked] = useState(false);

  useEffect(() => {
    const es = new EventSource("/api/events");
    es.onopen = () => setConnected(true);
    es.onerror = () => {
      setConnected(false);
      // The browser gives up on a refusal, but doesn't say what it was
      if (es.readyState === EventSource.CLOSED) void fetch("/api/state").then((r) => r.status === 401 && setLocked(true), () => {});
    };
    es.addEventListener("state", (e) => {
      const s = JSON.parse((e as MessageEvent).data) as AppState;
      setState(s);
      setProgress(s.scanning ? s.progress : null);
    });
    es.addEventListener("progress", (e) => {
      setProblem(null);
      setProgress(JSON.parse((e as MessageEvent).data));
      setState((s) => (s ? { ...s, scanning: true } : s));
    });
    es.addEventListener("deep-progress", (e) => {
      setProblem(null);
      const deepScan = JSON.parse((e as MessageEvent).data);
      setState((s) => (s ? { ...s, deepScan } : s));
    });
    es.addEventListener("problem", (e) => setProblem(JSON.parse((e as MessageEvent).data) as Problem));
    return () => es.close();
  }, []);

  return { state, progress, problem, connected, locked, setProblem };
}

export async function startScan() {
  const res = await fetch("/api/scan", { method: "POST" });
  if (!res.ok && res.status !== 409) throw new Error((await res.json()).error ?? "Failed to start scan");
}

export async function startDeepScan(mac: string) {
  const res = await fetch(`/api/devices/${encodeURIComponent(mac)}/deep-scan`, { method: "POST" });
  if (!res.ok) throw new Error((await res.json()).error ?? "Failed to start deep scan");
}

export async function refreshTools() {
  const res = await fetch("/api/tools/refresh", { method: "POST" });
  if (!res.ok) throw new Error("Couldn't check for tools");
}

export async function preparePrivilegedScan(mac: string) {
  const res = await fetch(`/api/devices/${encodeURIComponent(mac)}/privileged`, { method: "POST" });
  if (!res.ok) throw new Error((await res.json()).error ?? "Couldn't prepare the command");
}

export const cancelPrivilegedScan = (mac: string) => send(`/api/devices/${encodeURIComponent(mac)}/privileged`, "DELETE");

export async function prepareDhcpCheck() {
  const res = await fetch("/api/network/dhcp-check", { method: "POST" });
  if (!res.ok) throw new Error((await res.json()).error ?? "Couldn't prepare the command");
}

export const cancelDhcpCheck = () => send("/api/network/dhcp-check", "DELETE");

/** Results for a network this Mac isn't on now. Fetched again whenever anything changes. */
export function useNetworkView(id: string | null, state: AppState | null) {
  const [view, setView] = useState<{ id: string; data: NetworkView } | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!id) return;
    let stale = false;
    fetch(`/api/networks/${encodeURIComponent(id)}`)
      .then((r) => (r.ok ? (r.json() as Promise<NetworkView>) : Promise.reject(new Error())))
      .then((data) => {
        if (stale) return;
        setView({ id, data });
        setFailed(false);
      })
      .catch(() => !stale && setFailed(true));
    return () => {
      stale = true;
    };
  }, [id, state, attempt]);
  const retry = () => {
    setFailed(false);
    setAttempt((n) => n + 1);
  };
  return { view: id && view?.id === id ? view.data : null, failed, retry };
}

async function send(url: string, method: string, body?: unknown) {
  const res = await fetch(url, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error ?? "That didn’t work");
  return json;
}

export const renameNetwork = (id: string, name: string | null) => send(`/api/networks/${encodeURIComponent(id)}`, "PATCH", { name });
export const forgetNetwork = (id: string) => send(`/api/networks/${encodeURIComponent(id)}`, "DELETE");
/** What the router shows to prove who it is. Doesn't send it anything */
export const readRouterCertificate = (id: string): Promise<RouterCertificate> => send(`/api/networks/${encodeURIComponent(id)}/router-certificate`, "POST");
/** Tries it on the router with that certificate, and only saves it if it works */
export const saveRouterLogin = (id: string, username: string, password: string, fingerprint: string) =>
  send(`/api/networks/${encodeURIComponent(id)}/router-login`, "POST", { username, password, fingerprint });
export const removeRouterLogin = (id: string) => send(`/api/networks/${encodeURIComponent(id)}/router-login`, "DELETE");
export const updateSettings = (patch: Partial<Settings>) => send("/api/settings", "PATCH", patch);
/** Shows macOS's Location question, and resolves once it's answered */
export const requestWifiAccess = (): Promise<{ access: LocationAccess | null }> => send("/api/settings/wifi-access", "POST");

export const checkForUpdate = () => send("/api/update/check", "POST");
export const downloadUpdate = () => send("/api/update/download", "POST");
export const restartToUpdate = () => send("/api/update/restart", "POST");

export const setAutoScan = (id: string, autoScanHours: AutoScanHours) => send(`/api/networks/${encodeURIComponent(id)}`, "PATCH", { autoScanHours });
export const setPresence = (id: string, presence: Partial<PresenceSettings>) => send(`/api/networks/${encodeURIComponent(id)}`, "PATCH", { presence });
export const acceptFinding = (networkId: string, key: string, note: string) =>
  send(`/api/networks/${encodeURIComponent(networkId)}/accepted`, "POST", { key, note });
export const unacceptFinding = (networkId: string, key: string) =>
  send(`/api/networks/${encodeURIComponent(networkId)}/accepted/${encodeURIComponent(key)}`, "DELETE");
export const reportUrl = (networkId: string, hideNames: boolean) =>
  `/api/networks/${encodeURIComponent(networkId)}/report${hideNames ? "?names=hidden" : ""}`;

export const runSpeedTest = () => send("/api/speed-test", "POST");
export const runConnectionCheck = () => send("/api/connection-check", "POST");
export const runRoomCheck = (room: string, speed: boolean) => send("/api/room-check", "POST", { room, speed });
export const deleteRoom = (networkId: string, room: string) => send(`/api/networks/${encodeURIComponent(networkId)}/rooms/${encodeURIComponent(room)}`, "DELETE");

/** How a network has been working. Fetched again when anything changes, and each minute for new signal readings. */
export const useHealth = (networkId: string, hours: HealthHours, state: AppState) => useHistory<NetworkHealth>("health", networkId, hours, state);

/** How much data the home has used. `data` is null when no router on the network has said. */
export const useUsage = (networkId: string, hours: HealthHours, state: AppState) => useHistory<UsageHistory | null>("usage", networkId, hours, state);

function useHistory<T>(kind: "health" | "usage", networkId: string, hours: HealthHours, state: AppState) {
  const [loaded, setLoaded] = useState<{ networkId: string; hours: HealthHours; data: T } | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let stale = false;
    const load = () =>
      fetch(`/api/networks/${encodeURIComponent(networkId)}/${kind}?hours=${hours}`)
        .then((r) => (r.ok ? (r.json() as Promise<T>) : Promise.reject(new Error())))
        .then((data) => {
          if (stale) return;
          setLoaded({ networkId, hours, data });
          setFailed(false);
        })
        .catch(() => !stale && setFailed(true));
    void load();
    const timer = setInterval(() => void load(), 60_000);
    return () => {
      stale = true;
      clearInterval(timer);
    };
  }, [kind, networkId, hours, state]);
  // The last chart stays up while another length of time loads, but never another network's
  return { loaded: loaded?.networkId === networkId ? loaded : null, failed };
}

export interface DevicePatch {
  trusted?: boolean;
  nickname?: string | null;
  reviewed?: true;
  kind?: DeviceKind | null;
  note?: string | null;
  notify?: PresenceNotify | null;
  networkId?: string;
}
export const updateDevice = (mac: string, patch: DevicePatch) => send(`/api/devices/${encodeURIComponent(mac)}`, "PATCH", patch);

/** A device's history on one network. Fetched again after each scan, and each minute for new visits. */
export function useTimeline(networkId: string, mac: string, scanId: string) {
  const [timeline, setTimeline] = useState<DeviceTimeline | null>(null);
  useEffect(() => {
    let stale = false;
    const load = () =>
      fetch(`/api/networks/${encodeURIComponent(networkId)}/devices/${encodeURIComponent(mac)}/timeline`)
        .then((r) => (r.ok ? (r.json() as Promise<DeviceTimeline>) : null))
        .then((t) => !stale && setTimeline(t))
        .catch(() => {});
    void load();
    const timer = setInterval(() => void load(), 60_000);
    return () => {
      stale = true;
      clearInterval(timer);
    };
  }, [networkId, mac, scanId]);
  return timeline;
}
