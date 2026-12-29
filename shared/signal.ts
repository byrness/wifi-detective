import type { Device, DeviceLink } from "./types.ts";

/** Whether a connected device's latest reading, or estimate, was weak */
export const hasWeakSignal = (d: Device) => !d.offline && !d.mayBeOffline && d.link?.strength === "weak";

/** For example "5 GHz · 2 of 5 bars", "Ethernet", or "20% of replies lost" for an estimate */
export const linkText = (link: DeviceLink) =>
  link.type === "ethernet" ? "Ethernet" : [link.band ?? (link.type && "Wi-Fi"), link.reading].filter(Boolean).join(" · ");

/** What a Wi-Fi signal in dBm is like to use. Each starts at its `from`. */
export const SIGNAL_LEVELS = [
  { label: "Excellent", from: -55 },
  { label: "Good", from: -65 },
  { label: "Fair", from: -75 },
  { label: "Weak", from: -Infinity },
];
export const signalQuality = (dbm: number) => SIGNAL_LEVELS.find((l) => dbm >= l.from)!.label;
