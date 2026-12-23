import type { DeviceKind, Severity } from "./types.ts";

export const KIND_LABEL: Record<DeviceKind, string> = {
  router: "Network gear",
  computer: "Computer",
  phone: "Phone / tablet",
  tv: "TV / streamer",
  speaker: "Speaker",
  camera: "Camera",
  printer: "Printer",
  iot: "Smart home",
  fitness: "Health & fitness",
  console: "Game console",
  nas: "Storage",
  unknown: "Unknown",
};

export const SEVERITY_LABEL: Record<Severity, string> = {
  critical: "Critical",
  high: "High",
  medium: "Medium",
  low: "Low",
  info: "Info",
};
