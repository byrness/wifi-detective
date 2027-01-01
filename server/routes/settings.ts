import { Router } from "express";
import { live, publishState } from "../live.ts";
import { requestWifiAccess, wifiNameStatus } from "../scanner/wifi-name.ts";
import { store } from "../store.ts";
import { DEVICE_SECONDS, LOG_MEGABYTES, SIGNAL_MINUTES, USAGE_MINUTES } from "../../shared/types.ts";

export const routes = Router();

routes.patch("/api/settings", (req, res) => {
  const { trustScope, wifiNames, signalMinutes, usageMinutes, deviceSeconds, routerDetails, notifications, menuBar, updateChecks, logMegabytes } = req.body ?? {};
  if (trustScope !== undefined && trustScope !== "shared" && trustScope !== "network")
    return res.status(400).json({ error: "trustScope must be shared or network" });
  if (wifiNames !== undefined && typeof wifiNames !== "boolean") return res.status(400).json({ error: "wifiNames must be boolean" });
  if (routerDetails !== undefined && typeof routerDetails !== "boolean") return res.status(400).json({ error: "routerDetails must be boolean" });
  if (signalMinutes !== undefined && !SIGNAL_MINUTES.includes(signalMinutes))
    return res.status(400).json({ error: `signalMinutes must be one of ${SIGNAL_MINUTES.join(", ")}` });
  if (usageMinutes !== undefined && !USAGE_MINUTES.includes(usageMinutes))
    return res.status(400).json({ error: `usageMinutes must be one of ${USAGE_MINUTES.join(", ")}` });
  if (deviceSeconds !== undefined && !DEVICE_SECONDS.includes(deviceSeconds))
    return res.status(400).json({ error: `deviceSeconds must be one of ${DEVICE_SECONDS.join(", ")}` });
  if (wifiNames && !wifiNameStatus().available) return res.status(400).json({ error: "Wi-Fi names are only available in the Mac app" });
  for (const [key, value] of Object.entries({ notifications, menuBar, updateChecks })) {
    if (value === undefined) continue;
    if (typeof value !== "boolean") return res.status(400).json({ error: `${key} must be boolean` });
    if (!live.desktop) return res.status(400).json({ error: "This is only available in the Mac app" });
  }
  if (logMegabytes !== undefined) {
    if (!LOG_MEGABYTES.includes(logMegabytes)) return res.status(400).json({ error: `logMegabytes must be one of ${LOG_MEGABYTES.join(", ")}` });
    if (!live.desktop) return res.status(400).json({ error: "This is only available in the Mac app" });
  }
  store.updateSettings({ trustScope, wifiNames, signalMinutes, usageMinutes, deviceSeconds, routerDetails, notifications, menuBar, updateChecks, logMegabytes });
  publishState();
  res.json({ ok: true });
});

// Shows macOS's Location question. Only ever started by the user, from Settings.
let asking = false;
routes.post("/api/settings/wifi-access", async (_req, res) => {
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
