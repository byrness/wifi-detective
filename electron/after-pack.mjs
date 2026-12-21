import { execFileSync } from "node:child_process";
import path from "node:path";

/**
 * Electron's template says the app wants the microphone, camera, Bluetooth and audio capture. Wi-Fi Detective uses
 * none of them, and without these entries macOS can't show a prompt for them. Runs before signing.
 */
const UNUSED = [
  "NSAudioCaptureUsageDescription",
  "NSBluetoothAlwaysUsageDescription",
  "NSBluetoothPeripheralUsageDescription",
  "NSCameraUsageDescription",
  "NSMicrophoneUsageDescription",
];

export default function afterPack({ appOutDir, packager }) {
  const plist = path.join(appOutDir, `${packager.appInfo.productFilename}.app`, "Contents", "Info.plist");
  for (const key of UNUSED) execFileSync("plutil", ["-remove", key, plist]);
}
