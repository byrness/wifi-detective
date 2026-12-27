import { Router } from "express";
import { currentAddress } from "../scanner/discovery.ts";
import { startDeepScan, startScan } from "../jobs/scans.ts";
import { BUSY, busy, publishState } from "../live.ts";
import { localNetwork } from "../scanner/network.ts";
import { detectTools, toolStatus } from "../scanner/nmap.ts";
import { buildCommand, buildNetworkCheckCommand, NETWORK_CHECK_KEY } from "../scanner/privileged.ts";
import { requireSameNetwork, saveOn } from "../current-network.ts";
import { store } from "../store.ts";

export const routes = Router();

routes.post("/api/scan", (_req, res) => {
  if (!startScan()) return res.status(409).json(BUSY);
  res.status(202).json({ ok: true });
});

routes.post("/api/devices/:mac/deep-scan", (req, res) => {
  if (busy()) return res.status(409).json(BUSY);
  const scan = store.lastScan;
  const device = scan?.devices.find((d) => d.mac === req.params.mac.toLowerCase());
  if (!scan || !device) return res.status(404).json({ error: "Unknown device — run a network scan first" });
  if (device.isSelf) return res.status(400).json({ error: "Deep scan targets other devices, not this computer" });
  if (device.ip.includes(":")) return res.status(400).json({ error: "Deep scans need an IPv4 address, and this device only has IPv6" });
  startDeepScan(scan, device);
  res.status(202).json({ ok: true });
});

// Re-check for nmap so users can install it without restarting the server
routes.post("/api/tools/refresh", async (_req, res) => {
  await detectTools();
  publishState();
  res.json(toolStatus());
});

// ---- Privileged scan: the app writes a command; the user runs it with sudo; we import the XML it produces
routes.post("/api/devices/:mac/privileged", async (req, res) => {
  const mac = req.params.mac.toLowerCase();
  const scan = store.lastScan;
  const device = scan?.devices.find((d) => d.mac === mac);
  if (!scan || !device) return res.status(404).json({ error: "Unknown device — run a network scan first" });
  if (device.isSelf) return res.status(400).json({ error: "Privileged scans target other devices, not this computer" });
  if (device.ip.includes(":")) return res.status(400).json({ error: "Privileged scans need an IPv4 address, and this device only has IPv6" });
  const tools = await detectTools();
  if (!tools.nmap.installed || !tools.nmap.path) return res.status(400).json({ error: "nmap isn't installed" });
  try {
    await requireSameNetwork(scan.networkId);
    const { interface: iface } = await localNetwork();
    const ip = await currentAddress(mac, device.ip, iface);
    const { command, outputPath } = buildCommand({ nmapPath: tools.nmap.path, ip, mac, iface });
    const request = { mac, ip, command, outputPath, createdAt: new Date().toISOString() };
    await saveOn(scan.networkId, (on) => store.savePrivilegedRequest(on, request));
    publishState();
    res.json(request);
  } catch (e) {
    res.status(400).json({ error: (e as Error).message });
  }
});

routes.delete("/api/devices/:mac/privileged", (req, res) => {
  store.deletePrivilegedRequest(req.params.mac.toLowerCase());
  publishState();
  res.json({ ok: true });
});

// ---- Quick network-wide DHCP check (no target device)
routes.post("/api/network/dhcp-check", async (_req, res) => {
  const scan = store.lastScan;
  if (!scan) return res.status(404).json({ error: "Run a network scan first" });
  const tools = await detectTools();
  if (!tools.nmap.installed || !tools.nmap.path) return res.status(400).json({ error: "nmap isn't installed" });
  try {
    await requireSameNetwork(scan.networkId);
    const { interface: iface } = await localNetwork();
    const { command, outputPath } = buildNetworkCheckCommand({ nmapPath: tools.nmap.path, iface });
    const request = { mac: NETWORK_CHECK_KEY, ip: "", command, outputPath, createdAt: new Date().toISOString() };
    await saveOn(scan.networkId, (on) => store.savePrivilegedRequest(on, request));
    publishState();
    res.json(store.networkCheckRequest);
  } catch (e) {
    res.status(400).json({ error: (e as Error).message });
  }
});

routes.delete("/api/network/dhcp-check", (_req, res) => {
  store.deletePrivilegedRequest(NETWORK_CHECK_KEY);
  publishState();
  res.json({ ok: true });
});
