import { Router } from "express";
import { busy, live, publishState } from "../live.ts";
import { buildReport } from "../report.ts";
import { routerLogins } from "../router-logins.ts";
import { store } from "../store.ts";
import { AUTO_SCAN_HOURS, GONE_MINUTES, PRESENCE_MINUTES, PRESENCE_NOTIFY } from "../../shared/types.ts";

export const routes = Router();

routes.get("/api/networks/:id", (req, res) => {
  const view = store.view(req.params.id);
  if (!view) return res.status(404).json({ error: "Unknown network" });
  res.json(view);
});

// A name of the user's, or null to go back to the automatic one. Which network it is never changes.
routes.patch("/api/networks/:id", (req, res) => {
  const { name: raw, autoScanHours, presence } = req.body ?? {};
  const name = typeof raw === "string" ? raw.trim() : raw;
  if (name === undefined && autoScanHours === undefined && presence === undefined) return res.status(400).json({ error: "Nothing to change" });
  if (name !== undefined && name !== null && (typeof name !== "string" || !name || name.length > 64))
    return res.status(400).json({ error: "The name must be 1 to 64 characters, or null for the automatic name" });
  if (autoScanHours !== undefined && !AUTO_SCAN_HOURS.includes(autoScanHours))
    return res.status(400).json({ error: `autoScanHours must be one of ${AUTO_SCAN_HOURS.join(", ")}` });
  if (presence !== undefined) {
    if (typeof presence !== "object" || presence === null) return res.status(400).json({ error: "presence must be an object" });
    const { minutes, notify, goneMinutes } = presence;
    if (minutes !== undefined && !PRESENCE_MINUTES.includes(minutes)) return res.status(400).json({ error: `minutes must be one of ${PRESENCE_MINUTES.join(", ")}` });
    if (goneMinutes !== undefined && !GONE_MINUTES.includes(goneMinutes)) return res.status(400).json({ error: `goneMinutes must be one of ${GONE_MINUTES.join(", ")}` });
    if (notify !== undefined && !PRESENCE_NOTIFY.includes(notify)) return res.status(400).json({ error: `notify must be one of ${PRESENCE_NOTIFY.join(", ")}` });
    if (notify !== undefined && !live.desktop) return res.status(400).json({ error: "Alerts are only available in the Mac app" });
  }
  const { id } = req.params;
  if (!store.networks.some((n) => n.id === id)) return res.status(404).json({ error: "Unknown network" });
  if (name !== undefined) store.renameNetwork(id, name);
  if (autoScanHours !== undefined) store.setAutoScan(id, autoScanHours);
  if (presence !== undefined) store.setPresence(id, { minutes: presence.minutes, notify: presence.notify, goneMinutes: presence.goneMinutes });
  publishState();
  res.json({ ok: true });
});

routes.get("/api/networks/:id/report", (req, res) => {
  const view = store.view(req.params.id);
  const network = store.networks.find((n) => n.id === req.params.id);
  const html = view && network && buildReport(view, network, req.query.names === "hidden");
  if (!html) return res.status(404).json({ error: "There's no scan to report on" });
  res.setHeader("Content-Disposition", `attachment; filename="wifi-detective-report-${view.lastScan!.finishedAt.slice(0, 10)}.html"`);
  res.type("html").send(html);
});

routes.delete("/api/networks/:id", (req, res) => {
  if (busy()) return res.status(409).json({ error: "Wait for the scan or test to finish first" });
  if (!store.forgetNetwork(req.params.id)) return res.status(404).json({ error: "Unknown network" });
  routerLogins.remove(req.params.id);
  publishState();
  try {
    store.eraseDeleted();
  } catch (e) {
    console.error("Couldn't clear deleted data from the disk:", e);
    return res.status(500).json({ error: "The scans are deleted, but traces of them may be left in the app’s data folder. Your disk may be full." });
  }
  res.json({ ok: true });
});
