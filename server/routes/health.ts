import { Router, type Response } from "express";
import { requireSameNetwork, saveOn } from "../current-network.ts";
import { BUSY, busy, live, publishState } from "../live.ts";
import { watchLine } from "../routers/line.ts";
import { measureDelays, readSignal, runSpeedTest, summarizeRadio, watchRadio } from "../scanner/health.ts";
import { localNetwork } from "../scanner/network.ts";
import { store } from "../store.ts";
import { ROOM_NAME_MAX } from "../../shared/rooms.ts";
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
async function runHealthTest(kind: "speed" | "connection" | "room", res: Response, test: (networkId: string) => Promise<void>) {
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

/** Speeds take a few seconds to build up, so replies are timed after that */
const BUSY_AFTER_MS = 3000;

// Uses a lot of data and connects to Apple's servers
routes.post("/api/speed-test", (_req, res) =>
  runHealthTest("speed", res, async (networkId) => {
    const net = await localNetwork();
    const [signalDbm, lineAfter] = await Promise.all([readSignal(net.interface), watchLine(net.gateway)]);
    const { delays: quiet, server } = await measureDelays(net.gateway);
    let over = false;
    const busyDelays = new Promise((r) => setTimeout(r, BUSY_AFTER_MS)).then(() => (over ? null : measureDelays(net.gateway, server).catch(() => null)));
    // A test that fails still leaves the quiet check, which may show why
    const outcome = await runSpeedTest().catch((e: Error) => e);
    over = true;
    const busy = await busyDelays;
    const line = await lineAfter();
    const failed = outcome instanceof Error;
    await saveOn(networkId, (on) => {
      const at = new Date().toISOString();
      if (!failed) store.saveSpeedTest(on, { ...outcome, at, signalDbm });
      store.saveConnectionCheck(on, { at, quiet, busy: failed || !busy ? null : busy.delays, signalDbm, line });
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
    await saveOn(networkId, (on) => store.saveConnectionCheck(on, { at: new Date().toISOString(), quiet, busy: null, signalDbm, line }));
  }),
);

const NOT_ON_WIFI = "Your Mac isn’t connected by Wi-Fi, so there’s no signal to measure. Unplug any network cable, join your Wi-Fi and try again.";

// The Wi-Fi where the Mac is now. Speed is only tested if it's asked for, because it uses a lot of data
routes.post("/api/room-check", (req, res) => {
  const { room: raw, speed: withSpeed } = req.body ?? {};
  const room = typeof raw === "string" ? raw.trim().replace(/\s+/g, " ") : "";
  if (!room || room.length > ROOM_NAME_MAX) return res.status(400).json({ error: `Give the room a name of up to ${ROOM_NAME_MAX} characters` });
  if (withSpeed !== undefined && typeof withSpeed !== "boolean") return res.status(400).json({ error: "speed must be true or false" });
  return runHealthTest("room", res, async (networkId) => {
    const net = await localNetwork();
    if ((await readSignal(net.interface)) === null) throw new Error(NOT_ON_WIFI);
    const { result, readings } = await watchRadio(net.interface, measureDelays(net.gateway));
    const radio = summarizeRadio(readings);
    if (!radio) throw new Error(NOT_ON_WIFI);
    // A speed test that fails still leaves the rest, which may show why
    const speed = withSpeed ? await runSpeedTest().catch((e: Error) => e) : null;
    const failed = speed instanceof Error;
    await saveOn(networkId, (on) =>
      store.saveRoomCheck(on, { at: new Date().toISOString(), room, ...radio, quiet: result.delays, speed: failed || !speed ? null : { downMbps: speed.downMbps, upMbps: speed.upMbps } }),
    );
    if (failed) throw new Error(`The room was saved without its speed. ${speed.message}`);
  });
});

routes.delete("/api/networks/:id/rooms/:room", (req, res) => {
  if (!store.deleteRoom(req.params.id, req.params.room)) return res.status(404).json({ error: "There are no checks of that room" });
  publishState();
  res.json({ ok: true });
});
