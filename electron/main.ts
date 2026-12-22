import path from "node:path";
import { app, BrowserWindow, dialog, nativeTheme, session, shell } from "electron";
import { startServer, type RunningServer } from "../server/app.ts";
import { setMenu } from "./menu.ts";
import { savedBounds, saveBounds } from "./window-state.ts";

// Not 4545, so browser mode can run at the same time. A fixed port keeps the saved theme, which belongs to the address.
const PORT = 4546;
const LOCAL_NETWORK_SETTINGS = "x-apple.systempreferences:com.apple.preference.security?Privacy_LocalNetwork";

let server: RunningServer | null = null;
let win: BrowserWindow | null = null;

// Two copies would share one database, so a second launch just shows the first copy's window
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (win?.isMinimized()) win.restore();
    win?.focus();
  });
  app.on("window-all-closed", () => app.quit());
  app.on("will-quit", () => server?.close());
  app
    .whenReady()
    .then(start)
    .catch((e: Error) => {
      console.error(e);
      dialog.showErrorBox("Wi-Fi Detective couldn’t start", e.message);
      app.quit();
    });
}

const WIFI_HELPER = "Wi-Fi Detective Network Name.app";

async function start() {
  server = await startServer({
    port: PORT,
    anyPortIfBusy: true,
    dataDir: path.join(app.getPath("userData"), "data"),
    distDir: path.join(app.getAppPath(), "dist"),
    wifiHelper: app.isPackaged
      ? path.join(process.resourcesPath, "..", "Helpers", WIFI_HELPER)
      : path.join(app.getAppPath(), "dist-electron", "helpers", WIFI_HELPER),
  });
  setMenu(() => server?.startScan());
  // The dashboard only ever needs to copy commands
  const allowed = (permission: string) => permission === "clipboard-sanitized-write";
  session.defaultSession.setPermissionRequestHandler((_wc, permission, allow) => allow(allowed(permission)));
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => allowed(permission));
  await openWindow(server);
}

async function openWindow({ url, isScanning }: RunningServer) {
  const w = new BrowserWindow({
    ...savedBounds(),
    minWidth: 420,
    minHeight: 480,
    show: false,
    title: "Wi-Fi Detective",
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#0f172a" : "#ffffff",
    // The dashboard is an ordinary web page with no access to Node or this Mac
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win = w;
  w.once("ready-to-show", () => w.show());

  // Links open in the default browser, never in this window
  w.webContents.setWindowOpenHandler(({ url: target }) => {
    if (target.startsWith("https://") || target === LOCAL_NETWORK_SETTINGS) void shell.openExternal(target);
    return { action: "deny" };
  });
  w.webContents.on("will-navigate", (e) => {
    if (new URL(e.url).origin !== url) e.preventDefault();
  });

  // Closing the window or quitting ends the app, so check first if that would lose a scan.
  // The dialog must not block: the scan runs in this process and carries on while it's open.
  let asking = false;
  let confirmed = false;
  w.on("close", (e) => {
    if (!isScanning() || confirmed) return saveBounds(w);
    e.preventDefault();
    if (asking) return;
    asking = true;
    void dialog
      .showMessageBox(w, {
        type: "warning",
        message: "Stop the scan and quit?",
        detail: "A scan is still running. Its results won’t be saved.",
        buttons: ["Keep Scanning", "Quit"],
        defaultId: 0,
        cancelId: 0,
      })
      .then(({ response }) => {
        asking = false;
        if (response !== 1) return;
        confirmed = true;
        app.quit();
      });
  });
  w.on("closed", () => (win = null));

  await w.loadURL(url);
}
