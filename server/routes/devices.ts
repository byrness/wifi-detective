import { Router } from "express";
import { live, publishState } from "../live.ts";
import { store } from "../store.ts";
import { KIND_LABEL } from "../../shared/labels.ts";
import { PRESENCE_NOTIFY, type DeviceKind } from "../../shared/types.ts";

export const routes = Router();

routes.patch("/api/devices/:mac", (req, res) => {
  const { trusted, nickname, networkId, reviewed, kind, note, notify } = req.body ?? {};
  if (networkId !== undefined && typeof networkId !== "string") return res.status(400).json({ error: "networkId must be a string" });
  if (trusted !== undefined && typeof trusted !== "boolean") return res.status(400).json({ error: "trusted must be boolean" });
  if (nickname !== undefined && nickname !== null && (typeof nickname !== "string" || nickname.length > 64))
    return res.status(400).json({ error: "nickname must be a string ≤ 64 chars" });
  if (reviewed !== undefined && reviewed !== true) return res.status(400).json({ error: "reviewed can only be true" });
  if (kind !== undefined && kind !== null && !Object.hasOwn(KIND_LABEL, kind)) return res.status(400).json({ error: "Unknown device type" });
  if (note !== undefined && note !== null && (typeof note !== "string" || note.length > 1000))
    return res.status(400).json({ error: "The note must be 1,000 characters or fewer" });
  if (notify !== undefined && notify !== null && !PRESENCE_NOTIFY.includes(notify)) return res.status(400).json({ error: `notify must be null or one of ${PRESENCE_NOTIFY.join(", ")}` });
  if (notify !== undefined && !live.desktop) return res.status(400).json({ error: "This is only available in the Mac app" });
  if (!store.updateDevice(req.params.mac.toLowerCase(), { trusted, nickname, reviewed, kind: kind as DeviceKind | null | undefined, note, notify }, networkId)) return res.status(404).json({ error: "Unknown device" });
  publishState();
  res.json({ ok: true });
});

routes.get("/api/networks/:id/devices/:mac/timeline", (req, res) => {
  const timeline = store.timeline(req.params.id, req.params.mac.toLowerCase());
  if (!timeline) return res.status(404).json({ error: "This device hasn't been seen on that network" });
  res.json(timeline);
});

// ---- Accepting a finding: it stops counting until its severity or the facts behind it change
routes.post("/api/networks/:id/accepted", (req, res) => {
  const { key, note } = req.body ?? {};
  if (typeof key !== "string") return res.status(400).json({ error: "key must be a finding's id" });
  if (note !== undefined && note !== null && (typeof note !== "string" || note.length > 500))
    return res.status(400).json({ error: "The note must be 500 characters or fewer" });
  if (key.startsWith("device-new:")) return res.status(400).json({ error: "Trust or review a new device instead" });
  if (!store.acceptFinding(req.params.id, key, note ?? null)) return res.status(404).json({ error: "That finding isn't there any more" });
  publishState();
  res.json({ ok: true });
});

routes.delete("/api/networks/:id/accepted/:key", (req, res) => {
  if (!store.unacceptFinding(req.params.id, req.params.key)) return res.status(404).json({ error: "That finding isn't accepted" });
  publishState();
  res.json({ ok: true });
});
