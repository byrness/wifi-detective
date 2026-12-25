import type { Device, DeviceLink } from "./types.ts";

/** Whether a connected device's latest reading, or estimate, was weak */
export const hasWeakSignal = (d: Device) => !d.offline && !d.mayBeOffline && d.link?.strength === "weak";

/** For example "5 GHz · 2 of 5 bars", "Ethernet", or "20% of replies lost" for an estimate */
export const linkText = (link: DeviceLink) =>
  link.type === "ethernet" ? "Ethernet" : [link.band ?? (link.type && "Wi-Fi"), link.reading].filter(Boolean).join(" · ");
