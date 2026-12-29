import { Menu, nativeImage, Tray } from "electron";
import type { AppState } from "../shared/types.ts";
import icon from "./assets/menu-bar@2x.png?inline";

interface Actions {
  open: () => void;
  scan: () => void;
  quit: () => void;
}

const ago = (iso: string) => {
  const minutes = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 48 * 60) return `${Math.floor(minutes / 60)} h ago`;
  return `${Math.floor(minutes / 1440)} days ago`;
};

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The lines at the top of the menu: where this Mac is, and how it's doing */
function summary(s: AppState): string[] {
  if (s.scanning) return ["Scanning…"];
  if (s.networkBlocked) return ["macOS is blocking scans"];
  if (s.connection === "offline") return ["Not connected to a network"];
  if (s.connection === "vpn") return ["A VPN is on, so scans are paused"];
  if (s.connection === "new" || !s.lastScan) return ["This network hasn’t been scanned"];
  const name = s.networks.find((n) => n.id === s.currentNetworkId)?.name ?? "Your network";
  const issues = s.lastScan.findings.filter((f) => ["critical", "high", "medium"].includes(f.severity)).length;
  return [`${name}: ${s.lastScan.score} of 100, ${issues ? count(issues, "issue", "issues") : "no issues"}`, `Scanned ${ago(s.lastScan.finishedAt)}`];
}

let tray: Tray | null = null;

/** Shows, updates or removes the menu bar item to match the setting. */
export function updateTray(state: AppState, actions: Actions) {
  if (!state.settings.menuBar) {
    tray?.destroy();
    tray = null;
    return;
  }
  if (!tray) {
    // A template image: macOS colors it to suit the menu bar
    const image = nativeImage.createFromBuffer(Buffer.from(icon.split(",")[1]!, "base64"), { scaleFactor: 2 });
    image.setTemplateImage(true);
    tray = new Tray(image);
    tray.setToolTip("Wi-Fi Detective");
  }
  tray.setContextMenu(
    Menu.buildFromTemplate([
      ...summary(state).map((label) => ({ label, enabled: false })),
      { type: "separator" },
      { label: "Open Wi-Fi Detective", click: actions.open },
      { label: "Scan Now", enabled: !state.scanning && !state.deepScan && !state.healthTest && state.connection !== "offline" && state.connection !== "vpn", click: actions.scan },
      { type: "separator" },
      { label: "Quit Wi-Fi Detective", click: actions.quit },
    ]),
  );
}
