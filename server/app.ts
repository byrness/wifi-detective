import express, { type Response } from "express";
import { rateLimit } from "express-rate-limit";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { closeDb, setDataDir } from "./db.ts";
import { LocalNetworkBlockedError, requireLocalNetwork } from "./scanner/access.ts";
import { measureDelays, readSignal, runSpeedTest } from "./scanner/health.ts";
import { localNetwork } from "./scanner/network.ts";
import { runScan } from "./scanner/scan.ts";
import { deepScan } from "./scanner/deep.ts";
import { detectTools, toolStatus } from "./scanner/nmap.ts";
import {
  archiveResultFile,
  buildCommand,
  buildNetworkCheckCommand,
  finishedAt,
  NETWORK_CHECK_KEY,
  parseDhcp,
  parsePrivilegedXml,
  pendingResultFiles,
  privilegedFindings,
} from "./scanner/privileged.ts";
import { stopCommands } from "./scanner/util.ts";
import { readConnection, sameConnection, watchNetworkChanges, type Connection } from "./scanner/connection.ts";
import { readWifiName, requestWifiAccess, setWifiHelper, wifiNameStatus } from "./scanner/wifi-name.ts";
import { KIND_LABEL } from "../shared/labels.ts";
import { buildReport } from "./report.ts";
import { canSaveLogins, routerLogins, setVault, type Vault } from "./router-logins.ts";
import { signInAdapter } from "./routers/index.ts";
import { readUsage, watchLine } from "./routers/line.ts";
import { checkLogin, routerCertificate, type SigningIn } from "./routers/session.ts";
import { describeNews, scanDue, signalDue, usageDue, type News } from "./schedule.ts";
import { store } from "./store.ts";
import { AUTO_SCAN_HOURS, HEALTH_HOURS, SIGNAL_MINUTES, USAGE_MINUTES, type AppState, type DeepScanStatus, type DeviceKind, type HealthHours, type RouterCertificate, type ScanProgress } from "../shared/types.ts";

const HOST = "127.0.0.1"; // localhost only — never exposed to the LAN

const app = express();
app.use(express.json());

// Reject requests whose Host header isn't localhost (guards against DNS-rebinding attacks from web pages)
app.use((req, res, next) => {
  const host = (req.headers.host ?? "").replace(/:\d+$/, "");
  if (host !== "127.0.0.1" && host !== "localhost") return res.status(403).send("Forbidden");
  next();
});

// Any web page can send a simple request here, such as one that starts a scan, even though it can't read the reply.
// Browsers say which site is asking, so refuse changes asked for by any page but the dashboard. A request without
// an Origin isn't from a web page.
app.use((req, res, next) => {
  const { origin, host } = req.headers;
  if (req.method !== "GET" && req.method !== "HEAD" && origin !== undefined && origin !== `http://${host}`) {
    return res.status(403).json({ error: "Only the dashboard can make changes." });
  }
  next();
});

// The demo shows made-up data, so it must never scan or read the real network into it
let demo = false;
app.use((req, res, next) => {
  const scans = /^\/api\/(scan|devices\/[^/]+\/(deep-scan|privileged)|network\/dhcp-check|speed-test|connection-check|settings\/wifi-access|networks\/[^/]+\/router-(login|certificate))$/;
  if (demo && req.method === "POST" && scans.test(req.path)) return res.status(403).json({ error: "This is a demo with made-up data, so it doesn't scan or test anything." });
  next();
});

let scanning = false;
/** The Health page's tests never run at the same time as a scan: each would spoil the other */
let healthTest: AppState["healthTest"] = null;
let networkBlocked = false;
let progress: ScanProgress | null = null;
let deep: DeepScanStatus | null = null;
let closing = false;
/** Set in the Mac app, which shows notifications and the menu bar item */
let desktop: DesktopHooks | null = null;
let notificationProblem: string | null = null;
const clients = new Set<Response>();

function broadcast(event: string, data: unknown) {
  const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const c of clients) c.write(msg);
}

/** Tells every open dashboard, and the Mac app's menu bar item, that something changed. */
function publishState() {
  const state = appState();
  broadcast("state", state);
  desktop?.onState(state);
}

function appState(): AppState {
  return {
    scanning,
    healthTest,
    networkBlocked,
    progress,
    lastScan: store.lastScan,
    history: store.history,
    knownDeviceCount: Object.keys(store.known).length,
    deepScan: deep,
    deepResults: store.deepResults,
    // The demo describes a made-up computer, not this one
    tools: demo ? { nmap: { installed: true, version: "7.95", path: null }, brew: true, checkedAt: new Date().toISOString() } : toolStatus(),
    privilegedRequests: store.privilegedRequests,
    privilegedResults: store.privilegedResults,
    dhcp: store.dhcp,
    networkCheckRequest: store.networkCheckRequest,
    networks: store.networks.map((n) => (signInAdapter(n.routerModel) ? { ...n, routerSignIn: routerLogins.status(n.id) } : n)),
    currentNetworkId: store.currentNetworkId,
    connection: store.connection,
    settings: store.settings,
    wifiName: wifiNameStatus(),
    canSaveLogins: canSaveLogins(),
    desktop: desktop && { notificationProblem },
  };
}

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

/** A blocked network gets its own message in the dashboard; anything else is reported as an error. */
function scanFailed(kind: string, err: Error) {
  if (closing) return;
  if (err instanceof LocalNetworkBlockedError) {
    networkBlocked = true;
    return;
  }
  console.error(`${kind} failed:`, err);
  broadcast("scan-error", { message: err.message });
}

/** Starts a network scan in the background. Returns false if a scan or a test is already running. */
function startScan(): boolean {
  if (scanning || deep || healthTest) return false;
  scanning = true;
  progress = { phase: "start", percent: 0, message: "Starting scan…" };
  broadcast("progress", progress);

  runScan((p) => {
    progress = p;
    broadcast("progress", p);
  })
    .then((result) => {
      networkBlocked = false;
      if (!desktop || closing || !store.settings.notifications) return;
      const name = store.networks.find((n) => n.id === result.networkId)?.name ?? "your network";
      const news = describeNews(store.news(result.networkId), name);
      if (news) desktop.onNews(news);
    })
    .catch((err: Error) => scanFailed("Scan", err))
    .finally(() => {
      scanning = false;
      progress = null;
      if (!closing) publishState();
    });
  return true;
}

/** Called just after checking the connection. Starts an automatic scan if this Mac is on a network that has them turned on and it's time for one. */
let attemptedAt = 0;
async function scanIfDue() {
  if (scanning || deep || healthTest || closing) return;
  const network = store.connection === "known" ? store.networks.find((n) => n.id === store.currentNetworkId) : undefined;
  if (!network?.autoScanHours || closing) return;
  const scannedAt = Date.parse(store.history.at(-1)?.finishedAt ?? "") || 0;
  if (!scanDue({ hours: network.autoScanHours, scannedAt, attemptedAt, now: Date.now() })) return;
  if (startScan()) attemptedAt = Date.now();
}

app.post("/api/scan", (_req, res) => {
  if (!startScan()) return res.status(409).json({ error: "A scan or another test is already running" });
  res.status(202).json({ ok: true });
});

app.post("/api/devices/:mac/deep-scan", (req, res) => {
  if (scanning || deep || healthTest) return res.status(409).json({ error: "A scan or another test is already running" });
  const mac = req.params.mac.toLowerCase();
  const device = store.lastScan?.devices.find((d) => d.mac === mac);
  if (!device) return res.status(404).json({ error: "Unknown device — run a network scan first" });
  if (device.isSelf) return res.status(400).json({ error: "Deep scan targets other devices, not this computer" });
  if (device.ip.includes(":")) return res.status(400).json({ error: "Deep scans need an IPv4 address, and this device only has IPv6" });

  deep = { mac, progress: { phase: "start", percent: 0, message: "Starting deep scan…" } };
  broadcast("deep-progress", deep);
  res.status(202).json({ ok: true });

  const report = (p: ScanProgress) => {
    deep = { mac, progress: p };
    broadcast("deep-progress", deep);
  };
  const { network, devices } = store.lastScan!;
  const neighbors = devices.filter((d) => !d.isSelf && !d.isGateway).map((d) => d.ip);
  const overIpv4 = device.openPorts.filter((p) => p.ipv6 !== "only"); // deep scans use IPv4
  const previouslyOpen = [...new Set([...overIpv4, ...(store.deepResults[mac]?.openTcp ?? [])].map((p) => p.port))];
  requireLocalNetwork(neighbors, () => report({ phase: "access", percent: 0, message: "Waiting for you to allow local network access…" }))
    .then(() => deepScan(device, previouslyOpen, network.gateway, report))
    .then((result) => {
      networkBlocked = false;
      store.saveDeepResult(result);
    })
    .then(() => detectTools())
    .catch((err: Error) => scanFailed("Deep scan", err))
    .finally(() => {
      deep = null;
      if (!closing) publishState();
    });
});

// Re-check for nmap so users can install it without restarting the server
app.post("/api/tools/refresh", async (_req, res) => {
  await detectTools();
  publishState();
  res.json(toolStatus());
});

// ---- Privileged scan: the app writes a command; the user runs it with sudo; we import the XML it produces
app.post("/api/devices/:mac/privileged", async (req, res) => {
  const mac = req.params.mac.toLowerCase();
  const scan = store.lastScan;
  const device = scan?.devices.find((d) => d.mac === mac);
  if (!scan || !device) return res.status(404).json({ error: "Unknown device — run a network scan first" });
  if (device.isSelf) return res.status(400).json({ error: "Privileged scans target other devices, not this computer" });
  if (device.ip.includes(":")) return res.status(400).json({ error: "Privileged scans need an IPv4 address, and this device only has IPv6" });
  const tools = await detectTools();
  if (!tools.nmap.installed || !tools.nmap.path) return res.status(400).json({ error: "nmap isn't installed" });
  try {
    const { command, outputPath } = buildCommand({ nmapPath: tools.nmap.path, ip: device.ip, mac, iface: scan.network.interface });
    const request = { mac, ip: device.ip, command, outputPath, createdAt: new Date().toISOString() };
    store.savePrivilegedRequest(request);
    publishState();
    res.json(request);
  } catch (e) {
    res.status(400).json({ error: (e as Error).message });
  }
});

app.delete("/api/devices/:mac/privileged", (req, res) => {
  store.deletePrivilegedRequest(req.params.mac.toLowerCase());
  publishState();
  res.json({ ok: true });
});

// ---- Quick network-wide DHCP check (no target device)
app.post("/api/network/dhcp-check", async (_req, res) => {
  const scan = store.lastScan;
  if (!scan) return res.status(404).json({ error: "Run a network scan first" });
  const tools = await detectTools();
  if (!tools.nmap.installed || !tools.nmap.path) return res.status(400).json({ error: "nmap isn't installed" });
  try {
    const { command, outputPath } = buildNetworkCheckCommand({ nmapPath: tools.nmap.path, iface: scan.network.interface });
    store.savePrivilegedRequest({ mac: NETWORK_CHECK_KEY, ip: "", command, outputPath, createdAt: new Date().toISOString() });
    publishState();
    res.json(store.networkCheckRequest);
  } catch (e) {
    res.status(400).json({ error: (e as Error).message });
  }
});

app.delete("/api/network/dhcp-check", (_req, res) => {
  store.deletePrivilegedRequest(NETWORK_CHECK_KEY);
  publishState();
  res.json({ ok: true });
});

/** Looks up which network this Mac is on, and tells the dashboard if it changed. */
let connection: Connection | null | undefined;
let lookingUp = false;
let retries = 0;
async function watchConnection() {
  if (lookingUp || closing) return;
  lookingUp = true;
  try {
    const now = await readConnection();
    if (now === undefined) {
      // Just joined a network and the router isn't known yet: look again shortly, a few times
      if (!closing && retries++ < 5) setTimeout(() => void watchConnection(), 2000);
      return;
    }
    retries = 0;
    if (sameConnection(now, connection)) return;
    connection = now;
    store.setConnection(now);
    if (!closing) publishState();
  } finally {
    lookingUp = false;
  }
}

// ---- Health: the Wi-Fi signal over time, and speed tests

/** Called once a minute. Notes this Mac's Wi-Fi signal for the Health page, as often as Settings says. Only on networks that have been scanned. */
let signalCheckedAt = 0;
async function recordSignal() {
  const networkId = store.connection === "known" ? store.currentNetworkId : null;
  if (!networkId || !signalDue({ minutes: store.settings.signalMinutes, checkedAt: signalCheckedAt, now: Date.now() })) return;
  signalCheckedAt = Date.now();
  const net = await localNetwork().catch(() => null);
  const dbm = net ? await readSignal(net.interface) : null;
  // It may have moved to another network, or that network may have been deleted, in the meantime
  if (dbm !== null && !closing && store.currentNetworkId === networkId) store.saveSignal(networkId, new Date().toISOString(), dbm);
}

/** Called once a minute. Notes the router's data totals for the Health page, as often as Settings says, if a router here counts them. */
let usageCheck = { networkId: "", checkedAt: 0, failed: false };
let readingUsage = false;
async function recordUsage() {
  const networkId = store.connection === "known" ? store.currentNetworkId : null;
  if (!networkId || readingUsage) return;
  // Straight away after joining a network
  const last = usageCheck.networkId === networkId ? usageCheck : { checkedAt: 0, failed: false };
  if (!usageDue({ minutes: store.settings.usageMinutes, ...last, known: store.hasUsage(networkId), now: Date.now() })) return;
  readingUsage = true;
  try {
    const net = await localNetwork().catch(() => null);
    const reading = net && (await readUsage(net.gateway));
    if (closing) return;
    usageCheck = { networkId, checkedAt: Date.now(), failed: !reading };
    if (reading && store.currentNetworkId === networkId) store.saveUsage(networkId, reading);
  } finally {
    readingUsage = false;
  }
}

app.get("/api/networks/:id/usage", (req, res) => {
  const hours = Number(req.query.hours ?? 24) as HealthHours;
  if (!HEALTH_HOURS.includes(hours)) return res.status(400).json({ error: `hours must be one of ${HEALTH_HOURS.join(", ")}` });
  if (!store.networks.some((n) => n.id === req.params.id)) return res.status(404).json({ error: "Unknown network" });
  res.json(store.usage(req.params.id, hours));
});

app.get("/api/networks/:id/health", (req, res) => {
  const hours = Number(req.query.hours ?? 24) as HealthHours;
  if (!HEALTH_HOURS.includes(hours)) return res.status(400).json({ error: `hours must be one of ${HEALTH_HOURS.join(", ")}` });
  const health = store.health(req.params.id, hours);
  if (!health) return res.status(404).json({ error: "Unknown network" });
  res.json(health);
});

/** Runs one of the Health page's tests, alone, and answers once it's done. Only ever started by the user. */
async function runHealthTest(kind: "speed" | "connection", res: Response, test: (networkId: string) => Promise<void>) {
  if (scanning || deep || healthTest) return res.status(409).json({ error: "A scan or another test is already running" });
  const networkId = store.connection === "known" ? store.currentNetworkId : null;
  if (!networkId) return res.status(400).json({ error: "Scan this network first, so there’s somewhere to keep the result" });
  healthTest = kind;
  publishState();
  try {
    await requireSameNetwork(networkId);
    await test(networkId);
    if (!closing) res.json({ ok: true });
  } catch (e) {
    if (!closing) res.status(502).json({ error: (e as Error).message });
  } finally {
    healthTest = null;
    if (!closing) publishState();
  }
}

/** Looks for itself, because the connection the app last saw may be out of date while it's still working out a new one. */
async function requireSameNetwork(networkId: string) {
  const now = await readConnection();
  if (closing) return;
  if (!now || !sameConnection(now, connection) || store.currentNetworkId !== networkId)
    throw new Error("Your Mac’s network changed, so there’s no result to save. Try again in a moment.");
}

/** Saves a test's result, unless the Mac moved to another network while it ran. */
async function keepResult(networkId: string, save: () => void) {
  await requireSameNetwork(networkId);
  if (!closing) save();
}

/** Speeds take a few seconds to build up, so replies are timed after that */
const BUSY_AFTER_MS = 3000;

// Uses a lot of data and connects to Apple's servers
app.post("/api/speed-test", (_req, res) =>
  runHealthTest("speed", res, async (networkId) => {
    const net = await localNetwork();
    const [signalDbm, lineAfter] = await Promise.all([readSignal(net.interface), watchLine(net.gateway)]);
    const { delays: quiet, server } = await measureDelays(net.gateway);
    let over = false;
    const busyDelays = new Promise((r) => setTimeout(r, BUSY_AFTER_MS)).then(() => (over ? null : measureDelays(net.gateway, server)));
    // A test that fails still leaves the quiet check, which may show why
    const outcome = await runSpeedTest().catch((e: Error) => e);
    over = true;
    const busy = await busyDelays;
    const line = await lineAfter();
    const failed = outcome instanceof Error;
    await keepResult(networkId, () => {
      const at = new Date().toISOString();
      if (!failed) store.saveSpeedTest(networkId, { ...outcome, at, signalDbm });
      store.saveConnectionCheck(networkId, { at, quiet, busy: failed || !busy ? null : busy.delays, signalDbm, line });
    });
    if (failed) throw outcome;
  }),
);

app.post("/api/connection-check", (_req, res) =>
  runHealthTest("connection", res, async (networkId) => {
    const net = await localNetwork();
    const [signalDbm, lineAfter] = await Promise.all([readSignal(net.interface), watchLine(net.gateway)]);
    const { delays: quiet } = await measureDelays(net.gateway);
    const line = await lineAfter();
    await keepResult(networkId, () => store.saveConnectionCheck(networkId, { at: new Date().toISOString(), quiet, busy: null, signalDbm, line }));
  }),
);

/** Every few seconds, import any finished result file for a pending request. Only our own expected paths are read. */
function importPrivilegedResults() {
  const requests = store.privilegedRequests;
  const networkReq = store.networkCheckRequest;
  const keys = Object.keys(requests);
  if (networkReq) keys.push(NETWORK_CHECK_KEY);
  const files = pendingResultFiles(keys);
  if (!files.length) return;
  const scan = store.lastScan;
  const gateway = scan?.network.gateway ?? null;
  for (const { mac, xml, file } of files) {
    try {
      if (mac === NETWORK_CHECK_KEY) {
        const dhcp = parseDhcp(xml);
        if (!dhcp.checked) throw new Error("The result file has no DHCP check in it");
        const checkedAt = finishedAt(xml);
        store.saveDhcpCheck({ id: `dhcp-${checkedAt}`, checkedAt, source: "network-check", sourceMac: null, gateway, servers: dhcp.servers });
        archiveResultFile(file);
        console.log(`  Imported network DHCP check (${dhcp.servers.length} server(s))`);
        continue;
      }
      const reqInfo = requests[mac]!;
      const parsed = parsePrivilegedXml(xml, mac, reqInfo.ip, reqInfo.command);
      const device = scan?.devices.find((d) => d.mac === mac);
      const name = device?.nickname ?? device?.hostname ?? reqInfo.ip;
      const result = { ...parsed, findings: privilegedFindings(parsed, name) };
      // The DHCP part of a device scan is network-wide, so it's recorded as its own check
      const dhcp = parsed.dhcpChecked
        ? { id: `dhcp-${parsed.finishedAt}`, checkedAt: parsed.finishedAt, source: "device-scan" as const, sourceMac: mac, gateway, servers: parsed.dhcpServers }
        : undefined;
      store.savePrivilegedResult(result, dhcp);
      archiveResultFile(file);
      console.log(`  Imported privileged scan for ${reqInfo.ip}`);
    } catch (e) {
      console.error(`Couldn't import privileged scan ${file}:`, e);
      try {
        archiveResultFile(file, "-failed"); // set aside so we don't retry forever
      } catch {
        /* ignore */
      }
      if (mac === NETWORK_CHECK_KEY) store.deletePrivilegedRequest(NETWORK_CHECK_KEY);
      else store.deletePrivilegedRequest(mac);
    }
  }
  publishState();
}
// ---- Networks and settings
app.get("/api/networks/:id", (req, res) => {
  const view = store.view(req.params.id);
  if (!view) return res.status(404).json({ error: "Unknown network" });
  res.json(view);
});

// A name of the user's, or null to go back to the automatic one. Which network it is never changes.
app.patch("/api/networks/:id", (req, res) => {
  const { name: raw, autoScanHours } = req.body ?? {};
  const name = typeof raw === "string" ? raw.trim() : raw;
  if (name === undefined && autoScanHours === undefined) return res.status(400).json({ error: "Nothing to change" });
  if (name !== undefined && name !== null && (typeof name !== "string" || !name || name.length > 64))
    return res.status(400).json({ error: "The name must be 1 to 64 characters, or null for the automatic name" });
  if (autoScanHours !== undefined && !AUTO_SCAN_HOURS.includes(autoScanHours))
    return res.status(400).json({ error: `autoScanHours must be one of ${AUTO_SCAN_HOURS.join(", ")}` });
  const { id } = req.params;
  if (!store.networks.some((n) => n.id === id)) return res.status(404).json({ error: "Unknown network" });
  if (name !== undefined) store.renameNetwork(id, name);
  if (autoScanHours !== undefined) store.setAutoScan(id, autoScanHours);
  publishState();
  res.json({ ok: true });
});

// ---- Signing in to a router that needs it. The person sees its certificate first, then the password is tried, and only saved if it works
let signingIn = false;
/** Routers lock people out after a few wrong passwords, and nothing on this Mac should be able to guess them through here */
const signInLimit = rateLimit({
  windowMs: 5 * 60_000,
  limit: 5,
  message: { error: "That’s several tries in a row, so wait 5 minutes before trying again. It stops the router locking you out." },
});

/** Does something with the router of the network this Mac is on, one at a time, and answers with the result. */
async function withRouter(id: string, res: Response, act: (adapter: SigningIn, gateway: string) => Promise<object>) {
  if (!canSaveLogins()) return res.status(400).json({ error: "Router passwords can only be saved in the Mac app" });
  const adapter = signInAdapter(store.networks.find((n) => n.id === id)?.routerModel ?? null);
  if (!adapter) return res.status(404).json({ error: "This app can’t sign in to that network’s router" });
  if (scanning || signingIn) return res.status(409).json({ error: "Wait for the scan or sign-in to finish first" });
  signingIn = true;
  try {
    if (store.connection !== "known" || store.currentNetworkId !== id) throw new Error("Connect to this network first");
    await requireSameNetwork(id);
    const { gateway } = await localNetwork();
    if (!gateway) throw new Error("Couldn’t find the router’s address");
    const result = await act(adapter, gateway);
    if (!closing) res.json(result);
  } catch (e) {
    if (!closing) res.status(502).json({ error: (e as Error).message });
  } finally {
    signingIn = false;
  }
}

app.post("/api/networks/:id/router-certificate", (req, res) =>
  withRouter(req.params.id, res, async (adapter, gateway): Promise<RouterCertificate> => {
    const certificate = await routerCertificate(adapter, gateway);
    return { ...certificate, known: routerLogins.knows(req.params.id, certificate.fingerprint) };
  }),
);

// The fingerprint is the certificate the person agreed to. The password isn't sent to a router with any other
app.post("/api/networks/:id/router-login", signInLimit, (req, res) => {
  const { username, password, fingerprint } = req.body ?? {};
  const text = (v: unknown, max: number): v is string => typeof v === "string" && v.length > 0 && v.length <= max;
  if (!text(username, 64) || !text(password, 128)) return res.status(400).json({ error: "Enter the router’s username and password" });
  if (!text(fingerprint, 100)) return res.status(400).json({ error: "Check the router’s certificate first" });
  const id = String(req.params.id);
  return withRouter(id, res, async (adapter, gateway) => {
    const login = { username, password };
    await checkLogin(adapter, gateway, login, fingerprint);
    await routerLogins.save(id, login, fingerprint);
    if (!closing) publishState();
    return { ok: true };
  });
});

app.delete("/api/networks/:id/router-login", (req, res) => {
  if (!routerLogins.remove(req.params.id)) return res.status(404).json({ error: "There’s no saved password" });
  publishState();
  res.json({ ok: true });
});

// ---- Accepting a finding: it stops counting until its severity or the facts behind it change
app.post("/api/networks/:id/accepted", (req, res) => {
  const { key, note } = req.body ?? {};
  if (typeof key !== "string") return res.status(400).json({ error: "key must be a finding's id" });
  if (note !== undefined && note !== null && (typeof note !== "string" || note.length > 500))
    return res.status(400).json({ error: "The note must be 500 characters or fewer" });
  if (key.startsWith("device-new:")) return res.status(400).json({ error: "Trust or review a new device instead" });
  if (!store.acceptFinding(req.params.id, key, note ?? null)) return res.status(404).json({ error: "That finding isn't there any more" });
  publishState();
  res.json({ ok: true });
});

app.delete("/api/networks/:id/accepted/:key", (req, res) => {
  if (!store.unacceptFinding(req.params.id, req.params.key)) return res.status(404).json({ error: "That finding isn't accepted" });
  publishState();
  res.json({ ok: true });
});

app.get("/api/networks/:id/devices/:mac/timeline", (req, res) => {
  const timeline = store.timeline(req.params.id, req.params.mac.toLowerCase());
  if (!timeline) return res.status(404).json({ error: "This device hasn't been seen on that network" });
  res.json(timeline);
});

app.get("/api/networks/:id/report", (req, res) => {
  const view = store.view(req.params.id);
  const network = store.networks.find((n) => n.id === req.params.id);
  const html = view && network && buildReport(view, network, req.query.names === "hidden");
  if (!html) return res.status(404).json({ error: "There's no scan to report on" });
  res.setHeader("Content-Disposition", `attachment; filename="wifi-detective-report-${view.lastScan!.finishedAt.slice(0, 10)}.html"`);
  res.type("html").send(html);
});

app.delete("/api/networks/:id", (req, res) => {
  if (scanning || deep || healthTest) return res.status(409).json({ error: "Wait for the scan or test to finish first" });
  if (!store.forgetNetwork(req.params.id)) return res.status(404).json({ error: "Unknown network" });
  routerLogins.remove(req.params.id);
  publishState();
  res.json({ ok: true });
});

app.patch("/api/settings", (req, res) => {
  const { trustScope, wifiNames, signalMinutes, usageMinutes, routerDetails, notifications, menuBar } = req.body ?? {};
  if (trustScope !== undefined && trustScope !== "shared" && trustScope !== "network")
    return res.status(400).json({ error: "trustScope must be shared or network" });
  if (wifiNames !== undefined && typeof wifiNames !== "boolean") return res.status(400).json({ error: "wifiNames must be boolean" });
  if (routerDetails !== undefined && typeof routerDetails !== "boolean") return res.status(400).json({ error: "routerDetails must be boolean" });
  if (signalMinutes !== undefined && !SIGNAL_MINUTES.includes(signalMinutes))
    return res.status(400).json({ error: `signalMinutes must be one of ${SIGNAL_MINUTES.join(", ")}` });
  if (usageMinutes !== undefined && !USAGE_MINUTES.includes(usageMinutes))
    return res.status(400).json({ error: `usageMinutes must be one of ${USAGE_MINUTES.join(", ")}` });
  if (wifiNames && !wifiNameStatus().available) return res.status(400).json({ error: "Wi-Fi names are only available in the Mac app" });
  for (const [key, value] of Object.entries({ notifications, menuBar })) {
    if (value === undefined) continue;
    if (typeof value !== "boolean") return res.status(400).json({ error: `${key} must be boolean` });
    if (!desktop) return res.status(400).json({ error: "This is only available in the Mac app" });
  }
  store.updateSettings({ trustScope, wifiNames, signalMinutes, usageMinutes, routerDetails, notifications, menuBar });
  publishState();
  res.json({ ok: true });
});

// Shows macOS's Location question. Only ever started by the user, from Settings.
let asking = false;
app.post("/api/settings/wifi-access", async (_req, res) => {
  if (!wifiNameStatus().available) return res.status(400).json({ error: "Wi-Fi names are only available in the Mac app" });
  if (asking) return res.status(409).json({ error: "macOS is already asking" });
  asking = true;
  try {
    const access = await requestWifiAccess();
    publishState();
    res.json({ access });
  } finally {
    asking = false;
  }
});

app.patch("/api/devices/:mac", (req, res) => {
  const { trusted, nickname, networkId, reviewed, kind, note } = req.body ?? {};
  if (networkId !== undefined && typeof networkId !== "string") return res.status(400).json({ error: "networkId must be a string" });
  if (trusted !== undefined && typeof trusted !== "boolean") return res.status(400).json({ error: "trusted must be boolean" });
  if (nickname !== undefined && nickname !== null && (typeof nickname !== "string" || nickname.length > 64))
    return res.status(400).json({ error: "nickname must be a string ≤ 64 chars" });
  if (reviewed !== undefined && reviewed !== true) return res.status(400).json({ error: "reviewed can only be true" });
  if (kind !== undefined && kind !== null && !Object.hasOwn(KIND_LABEL, kind)) return res.status(400).json({ error: "Unknown device type" });
  if (note !== undefined && note !== null && (typeof note !== "string" || note.length > 1000))
    return res.status(400).json({ error: "The note must be 1,000 characters or fewer" });
  if (!store.updateDevice(req.params.mac.toLowerCase(), { trusted, nickname, reviewed, kind: kind as DeviceKind | null | undefined, note }, networkId)) return res.status(404).json({ error: "Unknown device" });
  publishState();
  res.json({ ok: true });
});

export interface DesktopHooks {
  onState: (state: AppState) => void;
  onNews: (news: News) => void;
  /** Encrypts router passwords with a key from the Keychain */
  vault: Vault;
}

export interface ServerOptions {
  port: number;
  /** Use any free port if that one is taken, instead of failing */
  anyPortIfBusy?: boolean;
  dataDir: string;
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
  close: () => void;
}

/** Opens the database and serves the API and dashboard on this computer only. Call once per process. */
export async function startServer({ port, anyPortIfBusy, dataDir, distDir, wifiHelper, demo: isDemo, desktop: hooks }: ServerOptions): Promise<RunningServer> {
  demo = !!isDemo;
  desktop = hooks ?? null;
  setDataDir(dataDir);
  setWifiHelper(wifiHelper ?? null);
  setVault(hooks?.vault ?? null);
  store.init(); // opens the database, runs migrations, imports the old JSON store once

  if (fs.existsSync(distDir)) {
    app.use(express.static(distDir));
    app.get(/^\/(?!api).*/, (_req, res) => res.sendFile(path.join(distDir, "index.html")));
  }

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
  const importer = setInterval(importPrivilegedResults, 3000);
  // macOS says when the network changes. The slow check is a backup for a change it doesn't report,
  // such as a router replaced by one at the same address.
  if (!demo) await watchConnection();
  const watcher = demo ? { stop() {} } : watchNetworkChanges(() => void watchConnection());
  const noteSignal = () => recordSignal().catch((e: Error) => console.error("Couldn't record the Wi-Fi signal:", e));
  const noteUsage = () => recordUsage().catch((e: Error) => console.error("Couldn't record data usage:", e));
  const backup = setInterval(() => !demo && void watchConnection().then(() => Promise.all([scanIfDue(), noteSignal(), noteUsage()])), 60_000);
  if (!demo) void noteSignal();

  // Learn whether Location access is still allowed (an update can reset it), without asking for anything
  if (store.settings.wifiNames && !demo) void readWifiName().then(() => !closing && publishState());
  if (!demo) void detectTools().then((t) => {
    if (closing) return;
    publishState();
    console.log(t.nmap.installed ? `  nmap ${t.nmap.version} found at ${t.nmap.path}` : "  nmap not found — deep scans will use the built-in scanner only");
  });

  return {
    url: `http://${HOST}:${(server.address() as AddressInfo).port}`,
    startScan,
    running: () => (scanning || deep ? "scan" : healthTest ? "test" : null),
    state: appState,
    setNotificationProblem(problem) {
      if (closing || problem === notificationProblem) return;
      notificationProblem = problem;
      publishState();
    },
    close() {
      if (closing) return;
      closing = true;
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
