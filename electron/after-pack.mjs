import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/**
 * macOS tells apps apart by this ID when it decides who may use the local network. Every app made with the same version
 * of Electron has the same one, so macOS can mistake this app for another, and block scans without ever asking.
 * Like any compiled program, each version gets its own.
 */
function giveOwnId(executable, name) {
  const file = fs.readFileSync(executable);
  if (file.readUInt32LE(0) !== 0xfeedfacf) throw new Error("The app isn't a program for one kind of Mac, so its ID can't be set");
  let at = 32; // the list of load commands comes after the header
  for (let left = file.readUInt32LE(16); left > 0; left--) {
    if (file.readUInt32LE(at) === 0x1b) {
      const id = createHash("sha256").update(name).update(file.subarray(at + 8, at + 24)).digest().subarray(0, 16);
      id[6] = (id[6] & 0x0f) | 0x80; // marks it as a made-up UUID, version 8
      id[8] = (id[8] & 0x3f) | 0x80;
      id.copy(file, at + 8);
      return fs.writeFileSync(executable, file);
    }
    at += file.readUInt32LE(at + 4);
  }
  throw new Error("The app has no ID to replace");
}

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
  const { productFilename, id, version } = packager.appInfo;
  const contents = path.join(appOutDir, `${productFilename}.app`, "Contents");
  giveOwnId(path.join(contents, "MacOS", productFilename), `${id} ${version}`);
  const plist = path.join(contents, "Info.plist");
  for (const key of UNUSED) execFileSync("plutil", ["-remove", key, plist]);
}
