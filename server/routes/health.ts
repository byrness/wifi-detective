import { Router, type Response } from "express";
import { requireSameNetwork } from "../current-network.ts";
import { BUSY, busy, live, publishState } from "../live.ts";
import { watchLine } from "../routers/line.ts";
import { measureDelays, readSignal, runSpeedTest } from "../scanner/health.ts";
import { localNetwork } from "../scanner/network.ts";
import { store } from "../store.ts";
import { HEALTH_HOURS, type HealthHours } from "../../shared/types.ts";

export const routes = Router();

routes.get("/api/networks/:id/usage", (req, res) => {
  const hours = Number(req.query.hours ?? 24) as HealthHours;
  if (!HEALTH_HOURS.includes(hours)) return res.status(400).json({ error: `hours must be one of ${HEALTH_HOURS.join(", ")}` });
  if (!store.networks.some((n) => n.id === req.params.id)) return res.status(404).json({ error: "Unknown network" });
  res.json(store.usage(req.params.id, hours));
});

routes.get("/api/networks/:id/health", (req, res) => {
  const hours = Number(req.query.hours ?? 24) as HealthHours;
  if (!HEALTH_HOURS.includes(hours)) return res.status(400).json({ error: `hours must be one of ${HEALTH_HOURS.join(", ")}` });
  const health = store.health(req.params.id, hours);
  if (!health) return res.status(404).json({ error: "Unknown network" });
  res.json(health);
});

/** Runs one of the Health page's tests, alone, and answers once it's done. Only ever started by the user. */
async function runHealthTest(kind: "speed" | "connection", res: Response, test: (networkId: string) => Promise<void>) {
  if (busy()) return res.status(409).json(BUSY);
  const networkId = store.connection === "known" ? store.currentNetworkId : null;
  if (!networkId) return res.status(400).json({ error: "Scan this network first, so there’s somewhere to keep the result" });
  live.healthTest = kind;
  publishState();
  try {
    await requireSameNetwork(networkId);
    await test(networkId);
    if (!live.closing) res.json({ ok: true });
  } catch (e) {
    if (!live.closing) res.status(502).json({ error: (e as Error).message });
  } finally {
    live.healthTest = null;
    if (!live.closing) publishState();
  }
}

/** Saves a test's result, unless the Mac moved to another network while it ran. */
async function keepResult(networkId: string, save: () => void) {
  await requireSameNetwork(networkId);
  if (!live.closing) save();
}

/** Speeds take a few seconds to build up, so replies are timed after that */
const BUSY_AFTER_MS = 3000;

// Uses a lot of data and connects to Apple's servers
routes.post("/api/speed-test", (_req, res) =>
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

routes.post("/api/connection-check", (_req, res) =>
  runHealthTest("connection", res, async (networkId) => {
    const net = await localNetwork();
    const [signalDbm, lineAfter] = await Promise.all([readSignal(net.interface), watchLine(net.gateway)]);
    const { delays: quiet } = await measureDelays(net.gateway);
    const line = await lineAfter();
    await keepResult(networkId, () => store.saveConnectionCheck(networkId, { at: new Date().toISOString(), quiet, busy: null, signalDbm, line }));
  }),
);
