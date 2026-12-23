import { Router, Laptop, Smartphone, Tv, Speaker, Cctv, Printer, Lightbulb, Gamepad2, Dumbbell, HardDrive, HelpCircle } from "lucide-react";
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
  fitness: Dumbbell,
  console: Gamepad2,
  nas: HardDrive,
  unknown: HelpCircle,
};

export { KIND_LABEL } from "../../../shared/labels.ts";

export function KindIcon({ kind, size = 18 }: { kind: DeviceKind; size?: number }) {
  const I = MAP[kind];
  return <I size={size} />;
}
