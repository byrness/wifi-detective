import { Router } from "express";
import { BUSY, busy, live } from "../live.ts";
import { checkForUpdate, downloadUpdate, restartToUpdate } from "../updates.ts";

export const routes = Router();

routes.use("/api/update", (_req, res, next) => {
  if (live.update) next();
  else res.status(400).json({ error: "Updates are only available in the installed Mac app" });
});

routes.post("/api/update/check", async (_req, res) => {
  await checkForUpdate();
  res.json({ ok: true });
});

routes.post("/api/update/download", (_req, res) => {
  if (downloadUpdate()) res.json({ ok: true });
  else res.status(409).json({ error: "There’s no update to download" });
});

routes.post("/api/update/restart", (_req, res) => {
  if (busy()) return res.status(409).json(BUSY);
  if (live.update?.stage !== "ready") return res.status(409).json({ error: "There’s no update to install" });
  res.json({ ok: true });
  // The answer has to get out before the app quits
  res.on("finish", () => restartToUpdate());
});
