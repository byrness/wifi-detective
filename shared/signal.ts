import type { Device, DeviceLink } from "./types.ts";

/** Whether the router's latest reading of a connected device was weak */
export const hasWeakSignal = (d: Device) => !d.offline && d.link?.strength === "weak";

/** For example "5 GHz · 2 of 5 bars" or "Ethernet" */
export const linkText = (link: DeviceLink) =>
  link.type === "ethernet" ? "Ethernet" : [link.band ?? "Wi-Fi", link.reading].filter(Boolean).join(" · ");
