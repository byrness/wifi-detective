import path from "node:path";
import { app, autoUpdater, BrowserWindow, dialog, nativeTheme, Notification, powerMonitor, safeStorage, session, shell } from "electron";
import { KEY_HEADER, newKey } from "../server/access-key.ts";
import { startServer, type RunningServer } from "../server/app.ts";
import { logFile, note, recordCrashes, recordErrors, recordSleep, setLogLimit, startLog } from "../server/log.ts";
import type { Vault } from "../server/router-logins.ts";
import type { News } from "../server/schedule.ts";
import { releasePage } from "../shared/release.ts";
import { routerPage } from "../shared/router.ts";
import type { AppState } from "../shared/types.ts";
import { setMenu } from "./menu.ts";
import { updateTray } from "./tray.ts";
import { createUpdater } from "./updates.ts";
import { savedBounds, saveBounds } from "./window-state.ts";

// Not 4545, so browser mode can run at the same time. A fixed port keeps the saved theme, which belongs to the address.
const PORT = 4546;
const LOCAL_NETWORK_SETTINGS = "x-apple.systempreferences:com.apple.preference.security?Privacy_LocalNetwork";

let server: RunningServer | null = null;
let win: BrowserWindow | null = null;
/** The person agreed to stop the scan or test, or there's none to stop, so nothing should hold up quitting */
let quitting = false;
let asking = false;
/** Restarting into a new version. Electron's updater closes the windows and quits by itself */
let updating = false;

/** With the menu bar item on, closing the window leaves the app running so automatic scans carry on */
const staysOpen = () => !!server?.state().settings.menuBar;

// Two copies would share one database, so a second launch just shows the first copy's window
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  // First, so it has anything that goes wrong while starting. Only here, because two copies would write to one file
  startLog(path.join(app.getPath("userData"), "logs"));
  recordErrors();
  recordCrashes();
  note(`Wi-Fi Detective ${app.getVersion()} started on macOS ${process.getSystemVersion()}`);
  app.on("second-instance", showWindow);
  app.on("activate", showWindow);
  app.on("window-all-closed", () => {
    if (updating) return;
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
  // The dashboard and menu only allow this when no scan or test is running
  autoUpdater.on("before-quit-for-update", () => {
    updating = true;
    quitting = true;
  });
  app.on("will-quit", () => {
    note("Wi-Fi Detective quit");
    server?.close();
    server = null;
  });
  app.on("child-process-gone", (_e, { type, reason }) => console.error(`Part of the app stopped: ${type}, ${reason}`));
  app.on("render-process-gone", (_e, _wc, { reason }) => console.error(`The window's page stopped: ${reason}`));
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
  setLogLimit(state.settings.logMegabytes);
  updateTray(state, trayActions);
}

// Kept while they're on screen, or clicking one may do nothing
const shownNews = new Set<Notification>();

function onNews({ title, body, page = "findings", device, always }: News) {
  if (win?.isFocused() && !always) return; // it's already in front of them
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
  const place = device ? `${page}/${device}` : page;
  n.on("click", () => {
    shownNews.delete(n);
    if (!server) return;
    if (!win) return void openWindow(server, `#${place}`).catch((e: Error) => console.error(e));
    showWindow();
    void win.webContents.executeJavaScript(`location.hash = ${JSON.stringify(place)}`).catch(() => {});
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
  const accessKey = newKey();
  server = await startServer({
    port: PORT,
    anyPortIfBusy: true,
    dataDir: path.join(app.getPath("userData"), "data"),
    accessKey,
    distDir: path.join(app.getAppPath(), "dist"),
    wifiHelper: app.isPackaged
      ? path.join(process.resourcesPath, "..", "Helpers", WIFI_HELPER)
      : path.join(app.getAppPath(), "dist-electron", "helpers", WIFI_HELPER),
    desktop: { onState, onNews, vault, updater: createUpdater() },
  });
  onState(server.state());
  recordSleep(powerMonitor);
  setMenu({ scan: () => server?.startScan(), showLog, checkForUpdates: app.isPackaged ? () => void checkForUpdates() : undefined });
  // Added here rather than given to the page, so nothing on the page can read it, and it's only ever sent to our own server
  const { url } = server;
  session.defaultSession.webRequest.onBeforeSendHeaders({ urls: ["http://127.0.0.1/*"] }, ({ url: target, requestHeaders }, send) =>
    send({ requestHeaders: new URL(target).origin === url ? { ...requestHeaders, [KEY_HEADER]: accessKey } : requestHeaders }),
  );
  // The dashboard only ever needs to copy commands
  const allowed = (permission: string) => permission === "clipboard-sanitized-write";
  session.defaultSession.setPermissionRequestHandler((_wc, permission, allow) => allow(allowed(permission)));
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => allowed(permission));
  await openWindow(server);
}

function showLog() {
  const file = logFile();
  if (file) shell.showItemInFolder(file);
}

/** From the menu, so it always answers, unlike the daily check */
async function checkForUpdates() {
  if (!server || asking) return;
  await server.updates.check();
  const update = server?.state().desktop?.update;
  if (!update) return;
  const { latest, stage, problem, version } = update;
  if (stage === "downloading") return showWindow(); // the dashboard says so
  const ask = (options: Electron.MessageBoxOptions) => (win ? dialog.showMessageBox(win, options) : dialog.showMessageBox(options));
  if (stage === "ready") {
    const busy = !!server?.running();
    const { response } = await ask({
      message: `Wi-Fi Detective ${latest} is ready to install`,
      detail: busy ? "Restart once the scan or test has finished, or it will install when you quit." : "It will also install by itself when you quit.",
      buttons: busy ? ["OK"] : ["Restart Now", "Later"],
      cancelId: busy ? 0 : 1,
    });
    if (!busy && response === 0) server?.updates.restart();
  } else if (problem && !latest) {
    await ask({ type: "warning", message: "Couldn’t check for updates", detail: "Check your internet connection and try again." });
  } else if (!latest) {
    await ask({ message: "You’re up to date", detail: `Wi-Fi Detective ${version} is the newest version.` });
  } else {
    const { response } = await ask({
      message: `Wi-Fi Detective ${latest} is available`,
      detail: `You have ${version}. The download is about 120 MB.`,
      buttons: ["Update", "What’s New", "Later"],
      cancelId: 2,
    });
    if (response === 0) {
      server?.updates.download();
      showWindow();
    } else if (response === 1) void shell.openExternal(releasePage(latest));
  }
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
