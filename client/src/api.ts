import { useEffect, useState } from "react";
import type { AppState, ScanProgress } from "../../shared/types.ts";

export function useAppState() {
  const [state, setState] = useState<AppState | null>(null);
  const [progress, setProgress] = useState<ScanProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [connected, setConnected] = useState(false);

  useEffect(() => {
    const es = new EventSource("/api/events");
    es.onopen = () => setConnected(true);
    es.onerror = () => setConnected(false);
    es.addEventListener("state", (e) => {
      const s = JSON.parse((e as MessageEvent).data) as AppState;
      setState(s);
      setProgress(s.scanning ? s.progress : null);
    });
    es.addEventListener("progress", (e) => {
      setError(null);
      setProgress(JSON.parse((e as MessageEvent).data));
      setState((s) => (s ? { ...s, scanning: true } : s));
    });
    es.addEventListener("deep-progress", (e) => {
      setError(null);
      const deepScan = JSON.parse((e as MessageEvent).data);
      setState((s) => (s ? { ...s, deepScan } : s));
    });
    es.addEventListener("scan-error", (e) => setError(JSON.parse((e as MessageEvent).data).message));
    return () => es.close();
  }, []);

  return { state, progress, error, connected, setError };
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

export async function cancelPrivilegedScan(mac: string) {
  await fetch(`/api/devices/${encodeURIComponent(mac)}/privileged`, { method: "DELETE" });
}

export async function prepareDhcpCheck() {
  const res = await fetch("/api/network/dhcp-check", { method: "POST" });
  if (!res.ok) throw new Error((await res.json()).error ?? "Couldn't prepare the command");
}

export async function cancelDhcpCheck() {
  await fetch("/api/network/dhcp-check", { method: "DELETE" });
}

export async function updateDevice(mac: string, patch: { trusted?: boolean; nickname?: string | null }) {
  const res = await fetch(`/api/devices/${encodeURIComponent(mac)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  });
  if (!res.ok) throw new Error((await res.json()).error ?? "Update failed");
}
