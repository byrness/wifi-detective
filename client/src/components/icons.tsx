import { Router, Laptop, Smartphone, Tv, Speaker, Cctv, Printer, Lightbulb, Gamepad2, HardDrive, HelpCircle } from "lucide-react";
import type { DeviceKind } from "../../../shared/types.ts";

const MAP: Record<DeviceKind, typeof Router> = {
  router: Router,
  computer: Laptop,
  phone: Smartphone,
  tv: Tv,
  speaker: Speaker,
  camera: Cctv,
  printer: Printer,
  iot: Lightbulb,
  console: Gamepad2,
  nas: HardDrive,
  unknown: HelpCircle,
};

export const KIND_LABEL: Record<DeviceKind, string> = {
  router: "Network gear",
  computer: "Computer",
  phone: "Phone / tablet",
  tv: "TV / streamer",
  speaker: "Speaker",
  camera: "Camera",
  printer: "Printer",
  iot: "Smart home",
  console: "Game console",
  nas: "Storage",
  unknown: "Unknown",
};

export function KindIcon({ kind, size = 18 }: { kind: DeviceKind; size?: number }) {
  const I = MAP[kind];
  return <I size={size} />;
}
