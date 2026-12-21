import express, { type Response } from "express";
import fs from "node:fs";
import path from "node:path";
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
import { store } from "./store.ts";
import type { AppState, DeepScanStatus, ScanProgress } from "../shared/types.ts";

const HOST = "127.0.0.1"; // localhost only — never exposed to the LAN
const PORT = Number(process.env.PORT ?? 4545);

store.init(); // opens data/wifi-detective.db, runs migrations, imports the old JSON store once

const app = express();
app.use(express.json());

// Reject requests whose Host header isn't localhost (guards against DNS-rebinding attacks from web pages)
app.use((req, res, next) => {
  const host = (req.headers.host ?? "").replace(/:\d+$/, "");
  if (host !== "127.0.0.1" && host !== "localhost") return res.status(403).send("Forbidden");
  next();
});

let scanning = false;
let progress: ScanProgress | null = null;
let deep: DeepScanStatus | null = null;
const clients = new Set<Response>();

function broadcast(event: string, data: unknown) {
  const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const c of clients) c.write(msg);
}

function appState(): AppState {
  return {
    scanning,
    progress,
    lastScan: store.lastScan,
    history: store.history,
    knownDeviceCount: Object.keys(store.known).length,
    deepScan: deep,
    deepResults: store.deepResults,
    tools: toolStatus(),
    privilegedRequests: store.privilegedRequests,
    privilegedResults: store.privilegedResults,
    dhcp: store.dhcp,
    networkCheckRequest: store.networkCheckRequest,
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

app.post("/api/scan", (_req, res) => {
  if (scanning || deep) return res.status(409).json({ error: "A scan is already running" });
  scanning = true;
  progress = { phase: "start", percent: 0, message: "Starting scan…" };
  broadcast("progress", progress);
  res.status(202).json({ ok: true });

  runScan((p) => {
    progress = p;
    broadcast("progress", p);
  })
    .then(() => broadcast("state", { ...appState(), scanning: false, progress: null }))
    .catch((err: Error) => {
      console.error("Scan failed:", err);
      broadcast("scan-error", { message: err.message });
    })
    .finally(() => {
      scanning = false;
      progress = null;
      broadcast("state", appState());
    });
});

app.post("/api/devices/:mac/deep-scan", (req, res) => {
  if (scanning || deep) return res.status(409).json({ error: "Another scan is already running" });
  const mac = req.params.mac.toLowerCase();
  const device = store.lastScan?.devices.find((d) => d.mac === mac);
  if (!device) return res.status(404).json({ error: "Unknown device — run a network scan first" });
  if (device.isSelf) return res.status(400).json({ error: "Deep scan targets other devices, not this computer" });

  deep = { mac, progress: { phase: "start", percent: 0, message: "Starting deep scan…" } };
  broadcast("deep-progress", deep);
  res.status(202).json({ ok: true });

  deepScan(device, store.lastScan?.network.gateway ?? null, (p) => {
    deep = { mac, progress: p };
    broadcast("deep-progress", deep);
  })
    .then((result) => store.saveDeepResult(result))
    .then(() => detectTools())
    .catch((err: Error) => {
      console.error("Deep scan failed:", err);
      broadcast("scan-error", { message: err.message });
    })
    .finally(() => {
      deep = null;
      broadcast("state", appState());
    });
});

// Re-check for nmap so users can install it without restarting the server
app.post("/api/tools/refresh", async (_req, res) => {
  await detectTools();
  broadcast("state", appState());
  res.json(toolStatus());
});

// ---- Privileged scan: the app writes a command; the user runs it with sudo; we import the XML it produces
app.post("/api/devices/:mac/privileged", async (req, res) => {
  const mac = req.params.mac.toLowerCase();
  const scan = store.lastScan;
  const device = scan?.devices.find((d) => d.mac === mac);
  if (!scan || !device) return res.status(404).json({ error: "Unknown device — run a network scan first" });
  if (device.isSelf) return res.status(400).json({ error: "Privileged scans target other devices, not this computer" });
  const tools = await detectTools();
  if (!tools.nmap.installed || !tools.nmap.path) return res.status(400).json({ error: "nmap isn't installed" });
  try {
    const { command, outputPath } = buildCommand({ nmapPath: tools.nmap.path, ip: device.ip, mac, iface: scan.network.interface });
    const request = { mac, ip: device.ip, command, outputPath, createdAt: new Date().toISOString() };
    store.savePrivilegedRequest(request);
    broadcast("state", appState());
    res.json(request);
  } catch (e) {
    res.status(400).json({ error: (e as Error).message });
  }
});

app.delete("/api/devices/:mac/privileged", (req, res) => {
  store.deletePrivilegedRequest(req.params.mac.toLowerCase());
  broadcast("state", appState());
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
    broadcast("state", appState());
    res.json(store.networkCheckRequest);
  } catch (e) {
    res.status(400).json({ error: (e as Error).message });
  }
});

app.delete("/api/network/dhcp-check", (_req, res) => {
  store.deletePrivilegedRequest(NETWORK_CHECK_KEY);
  broadcast("state", appState());
  res.json({ ok: true });
});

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
  broadcast("state", appState());
}
setInterval(importPrivilegedResults, 3000).unref();

app.patch("/api/devices/:mac", (req, res) => {
  const { trusted, nickname } = req.body ?? {};
  if (trusted !== undefined && typeof trusted !== "boolean") return res.status(400).json({ error: "trusted must be boolean" });
  if (nickname !== undefined && nickname !== null && (typeof nickname !== "string" || nickname.length > 64))
    return res.status(400).json({ error: "nickname must be a string ≤ 64 chars" });
  if (!store.updateDevice(req.params.mac.toLowerCase(), { trusted, nickname })) return res.status(404).json({ error: "Unknown device" });
  broadcast("state", appState());
  res.json({ ok: true });
});

// Serve the built web console
const dist = path.resolve(import.meta.dirname, "../dist");
if (fs.existsSync(dist)) {
  app.use(express.static(dist));
  app.get(/^\/(?!api).*/, (_req, res) => res.sendFile(path.join(dist, "index.html")));
}

void detectTools().then((t) => {
  broadcast("state", appState());
  console.log(t.nmap.installed ? `  nmap ${t.nmap.version} found at ${t.nmap.path}` : "  nmap not found — deep scans will use the built-in scanner only");
});

app.listen(PORT, HOST, () => {
  console.log(`\n  🔍 Wi-Fi Detective running at http://${HOST}:${PORT}\n`);
});
