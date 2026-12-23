import path from "node:path";
import { app, BrowserWindow, dialog, nativeTheme, Notification, safeStorage, session, shell } from "electron";
import { startServer, type RunningServer } from "../server/app.ts";
import type { Vault } from "../server/router-logins.ts";
import type { News } from "../server/schedule.ts";
import { routerPage } from "../shared/router.ts";
import type { AppState } from "../shared/types.ts";
import { setMenu } from "./menu.ts";
import { updateTray } from "./tray.ts";
import { savedBounds, saveBounds } from "./window-state.ts";

// Not 4545, so browser mode can run at the same time. A fixed port keeps the saved theme, which belongs to the address.
const PORT = 4546;
const LOCAL_NETWORK_SETTINGS = "x-apple.systempreferences:com.apple.preference.security?Privacy_LocalNetwork";

let server: RunningServer | null = null;
let win: BrowserWindow | null = null;
/** The person agreed to stop the scan or test, or there's none to stop, so nothing should hold up quitting */
let quitting = false;
let asking = false;

/** With the menu bar item on, closing the window leaves the app running so automatic scans carry on */
const staysOpen = () => !!server?.state().settings.menuBar;

// Two copies would share one database, so a second launch just shows the first copy's window
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", showWindow);
  app.on("activate", showWindow);
  app.on("window-all-closed", () => {
    if (staysOpen()) app.dock?.hide();
    else app.quit();
  });
  app.on("before-quit", (e) => {
    if (quitting || !server?.running()) {
      quitting = true;
      return;
    }
    e.preventDefault();
    void confirmQuit();
  });
  app.on("will-quit", () => {
    server?.close();
    server = null;
  });
  app
    .whenReady()
    .then(start)
    .catch((e: Error) => {
      if (quitting) return; // quitting while the window loads stops it loading, which isn't a failure
      console.error(e);
      dialog.showErrorBox("Wi-Fi Detective couldn’t start", e.message);
      quitting = true;
      app.quit();
    });
}

/** Asks before losing a scan or test. It must not block: they run in this process and carry on while the question is open. */
async function confirmQuit() {
  if (asking) return;
  asking = true;
  const testing = server?.running() === "test";
  const question = {
    type: "warning" as const,
    message: testing ? "Stop the test and quit?" : "Stop the scan and quit?",
    detail: testing ? "A test on the Health page is still running. Its result won’t be saved." : "A scan is still running. Its results won’t be saved.",
    buttons: [testing ? "Keep Testing" : "Keep Scanning", "Quit"],
    defaultId: 0,
    cancelId: 0,
  };
  const { response } = await (win ? dialog.showMessageBox(win, question) : dialog.showMessageBox(question));
  asking = false;
  if (response !== 1) return;
  quitting = true;
  app.quit();
}

function showWindow() {
  if (!server) return;
  if (!win) return void openWindow(server).catch((e: Error) => console.error(e));
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

const trayActions = { open: showWindow, scan: () => void server?.startScan(), quit: () => app.quit() };

function onState(state: AppState) {
  if (quitting) return;
  updateTray(state, trayActions);
}

// Kept while they're on screen, or clicking one may do nothing
const shownNews = new Set<Notification>();

function onNews({ title, body }: News) {
  if (win?.isFocused()) return; // it's already in front of them
  if (!Notification.isSupported()) return server?.setNotificationProblem("Notifications aren’t supported on this Mac.");
  const n = new Notification({ title, body });
  shownNews.add(n);
  n.on("show", () => server?.setNotificationProblem(null));
  n.on("failed", (_e, error) => {
    shownNews.delete(n);
    console.error("Notification failed:", error);
    server?.setNotificationProblem("macOS didn’t show the last notification. Check that Wi-Fi Detective is allowed under System Settings › Notifications.");
  });
  n.on("close", () => shownNews.delete(n));
  n.on("click", () => {
    shownNews.delete(n);
    if (!server) return;
    if (!win) return void openWindow(server, "#findings").catch((e: Error) => console.error(e));
    showWindow();
    void win.webContents.executeJavaScript(`location.hash = "findings"`).catch(() => {});
  });
  n.show();
}

/** The key is kept in the Keychain, where macOS only lets this app use it without asking */
const vault: Vault = {
  encrypt: async (text) => (await safeStorage.encryptStringAsync(text)).toString("base64"),
  decrypt: async (secret) => (await safeStorage.decryptStringAsync(Buffer.from(secret, "base64"))).result,
};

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
    desktop: { onState, onNews, vault },
  });
  onState(server.state());
  setMenu(() => server?.startScan());
  // The dashboard only ever needs to copy commands
  const allowed = (permission: string) => permission === "clipboard-sanitized-write";
  session.defaultSession.setPermissionRequestHandler((_wc, permission, allow) => allow(allowed(permission)));
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => allowed(permission));
  await openWindow(server);
}

async function openWindow({ url, running }: RunningServer, page = "") {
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
  void app.dock?.show();
  w.once("ready-to-show", () => w.show());

  // Links open in the default browser, never in this window. The router's page is the only one that may not be HTTPS
  w.webContents.setWindowOpenHandler(({ url: target }) => {
    const router = server && routerPage(server.state().lastScan);
    if (target.startsWith("https://") || target === LOCAL_NETWORK_SETTINGS || target === router) void shell.openExternal(target);
    return { action: "deny" };
  });
  w.webContents.on("will-navigate", (e) => {
    if (new URL(e.url).origin !== url) e.preventDefault();
  });

  // Unless the app stays in the menu bar, closing the window ends it, so check first if that would lose a scan or test
  w.on("close", (e) => {
    if (quitting || staysOpen() || !running()) return saveBounds(w);
    e.preventDefault();
    void confirmQuit();
  });
  w.on("closed", () => (win = null));

  await w.loadURL(`${url}/${page}`);
}
