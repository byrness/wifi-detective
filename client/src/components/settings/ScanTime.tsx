import type { DeviceSeconds } from "../../../../shared/types.ts";
import { updateSettings } from "../../api.ts";
import { ChoiceSetting } from "./ChoiceSetting.tsx";
import {  } from "../ui.tsx";

const LONGEST: [DeviceSeconds, string][] = [
  [10, "10 seconds"],
  [30, "30 seconds"],
  [60, "1 minute"],
  [120, "2 minutes"],
];

export function ScanTimeSetting({ seconds }: { seconds: DeviceSeconds }) {
  return (
    <ChoiceSetting
      id="scan-time"
      title="Scan time limit"
      label="Longest to listen to one device"
      options={LONGEST}
      value={seconds}
      onChange={(deviceSeconds) => updateSettings({ deviceSeconds })}
    >
      Scans ask each device’s open ports what they are. Most answer at once, but a faulty or hostile device can send its answer so slowly that a scan would never
      finish. After this long, the scan uses what it has and moves on. The ports are still listed and checked, but some may have less detail. Raise it if a slow
      device’s details are missing.
    </ChoiceSetting>
  );
}
