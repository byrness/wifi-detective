import { busy, live, publishState } from "./live.ts";
import { updateCheckDue } from "./schedule.ts";
import { store } from "./store.ts";

/** What the Mac app does for updates. The steps and their order are here, so they can be tested without Electron. */
export interface Updater {
  /** The version running now */
  version: string;
  /** Reads the update file of the newest published release */
  latest: () => Promise<unknown>;
  /** Downloads the newest version and checks who signed it. macOS puts it in place once the app quits */
  download: () => Promise<void>;
  /** Quits, updates and opens again */
  restart: () => void;
}

const VERSION = /^\d+\.\d+\.\d+$/;

export function isNewer(version: string, than: string): boolean {
  const [a, b] = [version, than].map((v) => v.split(".").map(Number));
  const i = a!.findIndex((n, at) => n !== b![at]);
  return i >= 0 && a![i]! > b![i]!;
}

/** The version in a release's update file, which electron/sign.sh writes. It ends up in a link, so it must look like one. */
export function readVersion(file: unknown): string {
  const version = (file as { currentRelease?: unknown } | null)?.currentRelease;
  if (typeof version !== "string" || !VERSION.test(version)) throw new Error("The update file doesn't give a version");
  return version;
}

let attemptedAt = 0;
let notifiedOf: string | null = null;

/** Looks for a newer version. Only says so: nothing is downloaded until the person asks. */
export async function checkForUpdate({ notify = false } = {}) {
  const { desktop, update } = live;
  if (!desktop?.updater || !update || update.checking || update.stage) return;
  attemptedAt = Date.now();
  update.checking = true;
  publishState();
  try {
    const version = readVersion(await desktop.updater.latest());
    update.latest = isNewer(version, update.version) ? version : null;
    update.checkedAt = new Date().toISOString();
    update.problem = null;
  } catch (e) {
    console.error("Couldn't check for updates:", e);
    update.problem = "Couldn’t check for updates. Try again later.";
  }
  update.checking = false;
  if (live.closing) return;
  publishState();
  if (!notify || !update.latest || update.latest === notifiedOf || !store.settings.notifications) return;
  notifiedOf = update.latest;
  desktop.onNews({ title: `Wi-Fi Detective ${update.latest} is available`, body: "Open the app to update.", page: "overview" });
}

/** Called each minute, and when the app opens. Opening shows the window, so only later checks need a notification. */
export function checkForUpdateIfDue({ opening = false } = {}) {
  const { update } = live;
  if (!update || live.closing || !store.settings.updateChecks) return;
  if (updateCheckDue({ attemptedAt, failed: !!update.problem, now: Date.now() })) void checkForUpdate({ notify: !opening });
}

/** Starts the download. Returns false if there's nothing to download, or it has already started. */
export function downloadUpdate(): boolean {
  const { desktop, update } = live;
  if (!desktop?.updater || !update?.latest || update.stage) return false;
  update.stage = "downloading";
  update.problem = null;
  publishState();
  desktop.updater
    .download()
    .then(() => (update.stage = "ready"))
    .catch((e: Error) => {
      console.error("Couldn't download the update:", e);
      update.stage = null;
      update.problem = `The update couldn’t be installed. ${e instanceof UpdateError ? e.message : "Try again, or download it from GitHub."}`;
    })
    .finally(() => !live.closing && publishState());
  return true;
}

/** An update problem with something the person can do about it */
export class UpdateError extends Error {}

/** Returns false if there's no update waiting, or a scan or test would be lost. */
export function restartToUpdate(): boolean {
  if (live.update?.stage !== "ready" || busy()) return false;
  live.desktop!.updater!.restart();
  return true;
}
