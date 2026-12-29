import type { Delay, Device, OpenPort, PresenceNotify } from "../../shared/types.ts";

export const NOTIFY_LABEL: Record<PresenceNotify, string> = { off: "Off", joins: "Joins", leaves: "Leaves", both: "Joins or leaves" };

export function timeAgo(iso: string): string {
  const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

const GENERIC_HOST = /^(linux|windows|localhost|unknown|android|espressif|esp_[0-9a-f]+|[0-9a-f]{12})$/i;

export function deviceName(d: Device): string {
  if (d.nickname) return d.nickname;
  if (d.upnp?.friendlyName) return d.upnp.friendlyName;
  const vendor = shortVendor(d.vendor);
  if (d.hostname && !GENERIC_HOST.test(d.hostname)) return d.hostname;
  if (vendor) return `${vendor} device`;
  return d.hostname ?? "Unknown device";
}

/** Software running on a port: nmap's structured identification when available, else the raw banner. */
export function portSoftware(p: OpenPort): string {
  const s = [p.product, p.version, p.extrainfo && `(${p.extrainfo})`].filter(Boolean).join(" ");
  return s || p.banner || "";
}

export { SIGNAL_LEVELS, signalQuality } from "../../shared/signal.ts";
export { SEVERITY_LABEL } from "../../shared/labels.ts";

export function shortVendor(v: string | null): string | null {
  if (!v) return null;
  const short = v
    .replace(/[,.]?\s*\b(Inc|Ltd|LLC|Co|Corporation|Corp|GmbH|Technologies|Technology|Electronics|BV|Trading|Systems|Computer|Interactive Entertainment|Precision Ind|Solutions and Networks|Communications?)\b.*$/i, "")
    .trim();
  return short || v;
}

export const mbps = (n: number) => `${n < 10 ? n.toFixed(1) : Math.round(n)} Mbps`;

export const reply = (d: Delay | null | undefined) => (!d || d.ms === null ? "No reply" : `${Math.round(d.ms)} ms${d.lostPct ? `, ${d.lostPct}% lost` : ""}`);

/** Bytes, the way providers count them: 1 GB is 1,000 MB */
export function size(bytes: number): string {
  const [n, unit] = bytes >= 999.5e9 ? [bytes / 1e12, "TB"] : bytes >= 999.5e6 ? [bytes / 1e9, "GB"] : [bytes / 1e6, "MB"];
  return unit === "MB" ? (n > 0 && n < 0.5 ? "Under 1 MB" : `${Math.round(n)} MB`) : `${n.toFixed(1)} ${unit}`;
}
