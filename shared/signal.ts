import type { Device, DeviceLink } from "./types.ts";

export type LinkStrength = "strong" | "fair" | "weak";

/** Out of the 5 bars the router shows. Null for a cable, or when the router gave no bars. */
export const linkStrength = (link: DeviceLink | undefined): LinkStrength | null =>
  link?.type !== "wifi" || link.bars === null ? null : link.bars <= 2 ? "weak" : link.bars === 3 ? "fair" : "strong";

/** Whether the router's latest reading of a connected device was weak */
export const hasWeakSignal = (d: Device) => !d.offline && linkStrength(d.link) === "weak";

/** For example "5 GHz · 2 of 5 bars" or "Ethernet" */
export const linkText = (link: DeviceLink) =>
  link.type === "ethernet" ? "Ethernet" : [link.band ?? "Wi-Fi", link.bars !== null && `${link.bars} of 5 bars`].filter(Boolean).join(" · ");
