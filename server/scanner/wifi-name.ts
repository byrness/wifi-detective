import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { run } from "../net/command.ts";
import type { LocationAccess } from "../../shared/types.ts";

/**
 * macOS only tells apps the Wi-Fi network's name once they have Location access. The Mac app includes a small helper
 * app that asks for it and reads the name. It never reads where you are. Browser mode has no helper.
 */
let helper: string | null = null;
let access: LocationAccess | null = null;

/** The helper app's path, or null where there's none. */
export function setWifiHelper(appPath: string | null) {
  helper = appPath && fs.existsSync(appPath) ? appPath : null;
}

export const wifiNameStatus = () => ({ available: !!helper, access });

interface HelperAnswer {
  access: LocationAccess;
  ssid?: string | null;
}

const executable = (app: string) => path.join(app, "Contents", "MacOS", path.basename(app, ".app"));

/** Reads the name without asking for anything. Null if there's no helper, no access or no Wi-Fi. */
export async function readWifiName(): Promise<string | null> {
  if (!helper) return null;
  const answer = parse(await run(executable(helper), ["read"]).catch(() => ""));
  if (answer) access = answer.access;
  return answer?.access === "allowed" ? (answer.ssid ?? null) : null;
}

/**
 * Asks macOS for Location access. The helper has to be opened as an app for macOS to show the question. Resolves
 * once it's answered, or after two minutes.
 */
export async function requestWifiAccess(): Promise<LocationAccess | null> {
  if (!helper) return null;
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "wifi-detective-")), "answer.json");
  await run("open", ["-W", "-n", "--env", `WIFI_NAME_ANSWER=${out}`, helper, "--args", "request"], 130_000).catch(() => "");
  const answer = fs.existsSync(out) ? parse(fs.readFileSync(out, "utf8")) : null;
  fs.rmSync(path.dirname(out), { recursive: true, force: true });
  if (answer) access = answer.access;
  return access;
}

function parse(text: string): HelperAnswer | null {
  try {
    const a = JSON.parse(text) as HelperAnswer;
    return ["allowed", "denied", "not-asked", "restricted"].includes(a.access) ? a : null;
  } catch {
    return null;
  }
}
