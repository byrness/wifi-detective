import { app, autoUpdater, net } from "electron";
import { UpdateError, type Updater } from "../server/updates.ts";

/** Goes to the newest published release, so a draft is never offered. Only a test build uses another address. */
const FEED = import.meta.env.VITE_UPDATE_FEED || "https://github.com/byrness/wifi-detective/releases/latest/download/releases.json";

/**
 * Updates through the updater built into Electron, Squirrel.Mac. It only accepts an app signed with the same Apple
 * certificate as this one, and `ElectronSquirrelPreventDowngrades` in electron-builder.yml makes it refuse an older one.
 */
export function createUpdater(): Updater | undefined {
  if (!app.isPackaged) return undefined;
  autoUpdater.on("error", (e) => console.error("Updater:", e)); // without a listener, an error would stop the app
  return {
    version: app.getVersion(),
    async latest() {
      const res = await net.fetch(FEED, { cache: "no-store", credentials: "omit", signal: AbortSignal.timeout(20_000) });
      if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
      return res.json();
    },
    async download() {
      const done = new AbortController();
      try {
        await new Promise<void>((resolve, reject) => {
          const on = (event: string, then: (arg?: unknown) => void) => {
            const listener = (arg?: unknown) => then(arg);
            autoUpdater.addListener(event as "error", listener);
            done.signal.addEventListener("abort", () => autoUpdater.removeListener(event as "error", listener));
          };
          on("update-downloaded", () => resolve());
          on("update-not-available", () => reject(new Error("The update is no longer there")));
          on("error", reject);
          autoUpdater.setFeedURL({ url: FEED, serverType: "json" });
          autoUpdater.checkForUpdates(); // also downloads it
        });
      } catch (e) {
        // macOS runs an app opened from the installer or Downloads in a read-only place, where it can't be replaced
        if (/read-only/.test((e as Error).message)) throw new UpdateError("Move Wi-Fi Detective to your Applications folder, open it from there and try again.");
        throw e;
      } finally {
        done.abort();
      }
    },
    restart: () => autoUpdater.quitAndInstall(),
  };
}
