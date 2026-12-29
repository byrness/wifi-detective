import express, { type ErrorRequestHandler } from "express";
import fs from "node:fs";
// oxlint-disable-next-line no-restricted-imports -- this is the server itself, which only listens on this Mac
import http from "node:http";
import type { AddressInfo } from "node:net";
import { openRoute, requireKey, setAccessKey } from "./access-key.ts";
import { watchConnection } from "./current-network.ts";
import { closeDb, setDataDir } from "./db.ts";
import { recordSignal, recordUsage } from "./jobs/readings.ts";
import { checkPresence } from "./jobs/presence.ts";
import { importPrivilegedResults } from "./jobs/results.ts";
import { scanIfDue, startScan } from "./jobs/scans.ts";
import { appState, clients, live, publishState, type DesktopHooks } from "./live.ts";
import { setVault } from "./router-logins.ts";
import { routes as deviceRoutes } from "./routes/devices.ts";
import { routes as healthRoutes } from "./routes/health.ts";
import { routes as networkRoutes } from "./routes/networks.ts";
import { routes as signInRoutes } from "./routes/router-sign-in.ts";
import { routes as scanRoutes } from "./routes/scans.ts";
import { routes as settingsRoutes } from "./routes/settings.ts";
import { routes as updateRoutes } from "./routes/updates.ts";
import { watchNetworkChanges } from "./scanner/connection.ts";
import { detectTools } from "./scanner/nmap.ts";
import { stopCommands } from "./net/command.ts";
import { readWifiName, setWifiHelper } from "./scanner/wifi-name.ts";
import { store } from "./store.ts";
import { checkForUpdate, checkForUpdateIfDue, downloadUpdate, restartToUpdate } from "./updates.ts";
import type { AppState } from "../shared/types.ts";

const HOST = "127.0.0.1"; // localhost only — never exposed to the LAN

/** Exported so tests can check every route it has, including ones added later */
export const app = express();
app.disable("x-powered-by");

// Other sites can't put the dashboard inside their own page, where they could trick someone into pressing its buttons
app.use((_req, res, next) => {
  res.set({
    "Content-Security-Policy":
      "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
    "X-Frame-Options": "DENY",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
  });
  next();
});

// Reject requests whose Host header isn't localhost (guards against DNS-rebinding attacks from web pages)
app.use((req, res, next) => {
  const host = (req.headers.host ?? "").replace(/:\d+$/, "");
  if (host !== "127.0.0.1" && host !== "localhost") res.status(403).send("Forbidden");
  else next();
});

// Any web page can send a simple request here, such as one that starts a scan, even though it can't read the reply.
// Browsers say which site is asking, so refuse changes asked for by any page but the dashboard. A request without
// an Origin isn't from a web page.
app.use((req, res, next) => {
  const { origin, host } = req.headers;
  if (req.method !== "GET" && req.method !== "HEAD" && origin !== undefined && origin !== `http://${host}`) {
    res.status(403).json({ error: "Only the dashboard can make changes." });
  } else next();
});

app.use(openRoute);
app.use("/api", requireKey);

// The demo shows made-up data, so it must never scan or read the real network into it
app.use((req, res, next) => {
  const scans = /^\/api\/(scan|devices\/[^/]+\/(deep-scan|privileged)|network\/dhcp-check|speed-test|connection-check|room-check|settings\/wifi-access|networks\/[^/]+\/router-(login|certificate))$/;
  if (live.demo && req.method === "POST" && scans.test(req.path)) res.status(403).json({ error: "This is a demo with made-up data, so it doesn't scan or test anything." });
  else next();
});

app.use(express.json());

app.get("/api/state", (_req, res) => res.json(appState()));

app.get("/api/events", (req, res) => {
  res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
  res.write(`event: state\ndata: ${JSON.stringify(appState())}\n\n`);
  clients.add(res);
  const ping = setInterval(() => res.write(": ping\n\n"), 25_000);
  req.on("close", () => {
    clearInterval(ping);
    clients.delete(res);
  });
});

for (const routes of [scanRoutes, healthRoutes, networkRoutes, signInRoutes, deviceRoutes, settingsRoutes, updateRoutes]) app.use(routes);
app.use("/api", (_req, res) => void res.status(404).json({ error: "There’s nothing at that address" }));

/** Express would answer with a web page, and print the whole error for a request that was simply malformed. */
const onError: ErrorRequestHandler = (err: Error & { status?: number }, _req, res, next) => {
  if (res.headersSent) return next(err);
  const theirs = !!err.status && err.status >= 400 && err.status < 500;
  if (!theirs) console.error("Couldn't answer a request:", err);
  res.status(theirs ? err.status! : 500).json({ error: theirs ? "That request couldn’t be understood" : "Something went wrong. Try again." });
};

export interface ServerOptions {
  port: number;
  /** Use any free port if that one is taken, instead of failing */
  anyPortIfBusy?: boolean;
  dataDir: string;
  /** What a request needs to use the API. Null leaves it open to every program on this Mac, for made-up data only */
  accessKey: string | null;
  /** Folder with the built dashboard */
  distDir: string;
  /** The helper app that reads the Wi-Fi name, in the Mac app only */
  wifiHelper?: string;
  /** Made-up data only: no scanning, and the real network isn't looked at */
  demo?: boolean;
  /** Only in the Mac app */
  desktop?: DesktopHooks;
}

export interface RunningServer {
  url: string;
  startScan: () => boolean;
  /** What quitting now would lose, if anything */
  running: () => "scan" | "test" | null;
  state: () => AppState;
  /** Why macOS didn't show a notification, or null once one works */
  setNotificationProblem: (problem: string | null) => void;
  /** For the Mac app's menu. The dashboard uses the API */
  updates: { check: () => Promise<void>; download: () => boolean; restart: () => boolean };
  close: () => void;
}

/** Opens the database and serves the API and dashboard on this computer only. Call once per process. */
export async function startServer({ port, anyPortIfBusy, dataDir, accessKey, distDir, wifiHelper, demo = false, desktop }: ServerOptions): Promise<RunningServer> {
  setAccessKey(accessKey);
  live.demo = demo;
  live.desktop = desktop ?? null;
  live.update = desktop?.updater ? { version: desktop.updater.version, latest: null, checking: false, checkedAt: null, stage: null, problem: null } : null;
  setDataDir(dataDir);
  setWifiHelper(wifiHelper ?? null);
  setVault(desktop?.vault ?? null);
  store.init(); // opens the database, runs migrations, imports the old JSON store once

  if (fs.existsSync(distDir)) app.use(express.static(distDir));
  app.use(onError); // has to come last

  const server = http.createServer(app);
  const listen = (p: number) =>
    new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(p, HOST, () => {
        server.off("error", reject);
        resolve();
      });
    });
  await listen(port).catch((e: NodeJS.ErrnoException) => {
    if (e.code !== "EADDRINUSE" || !anyPortIfBusy) throw e;
    return listen(0);
  });
  const importer = setInterval(() => void importPrivilegedResults().catch((e: Error) => console.error("Couldn't import a result:", e)), 3000);
  // macOS says when the network changes. The slow check is a backup for a change it doesn't report,
  // such as a router replaced by one at the same address.
  if (!demo) await watchConnection();
  const watcher = demo ? { stop() {} } : watchNetworkChanges(() => void watchConnection());
  const noteSignal = () => recordSignal().catch((e: Error) => console.error("Couldn't record the Wi-Fi signal:", e));
  const noteUsage = () => recordUsage().catch((e: Error) => console.error("Couldn't record data usage:", e));
  const notePresence = () => checkPresence().catch((e: Error) => !live.closing && console.error("Couldn't check who's here:", e.message));
  const eachMinute = async () => {
    checkForUpdateIfDue();
    await watchConnection();
    scanIfDue();
    await Promise.all([noteSignal(), noteUsage(), notePresence()]);
  };
  const backup = demo ? undefined : setInterval(() => void eachMinute().catch((e: Error) => console.error("Couldn't check the network:", e)), 60_000);
  if (!demo) void noteSignal();
  checkForUpdateIfDue({ opening: true });

  // Learn whether Location access is still allowed (an update can reset it), without asking for anything
  if (store.settings.wifiNames && !demo) void readWifiName().then(() => !live.closing && publishState());
  if (!demo) void detectTools().then((t) => {
    if (live.closing) return;
    publishState();
    console.log(t.nmap.installed ? `  nmap ${t.nmap.version} found at ${t.nmap.path}` : "  nmap not found — deep scans will use the built-in scanner only");
  });

  return {
    url: `http://${HOST}:${(server.address() as AddressInfo).port}`,
    startScan,
    running: () => (live.scanning || live.deep ? "scan" : live.healthTest ? "test" : null),
    state: appState,
    setNotificationProblem(problem) {
      if (live.closing || problem === live.notificationProblem) return;
      live.notificationProblem = problem;
      publishState();
    },
    updates: { check: () => checkForUpdate(), download: downloadUpdate, restart: restartToUpdate },
    close() {
      if (live.closing) return;
      live.closing = true;
      clearInterval(importer);
      watcher.stop();
      clearInterval(backup);
      stopCommands();
      server.close();
      server.closeAllConnections();
      closeDb();
    },
  };
}
