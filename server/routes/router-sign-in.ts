import { Router, type Response } from "express";
import { rateLimit } from "express-rate-limit";
import { requireSameNetwork } from "../current-network.ts";
import { live, publishState } from "../live.ts";
import { canSaveLogins, routerLogins } from "../router-logins.ts";
import { signInAdapter } from "../routers/index.ts";
import { checkLogin, routerCertificate, type SigningIn } from "../routers/session.ts";
import { localNetwork } from "../scanner/network.ts";
import { store } from "../store.ts";
import type { RouterCertificate } from "../../shared/types.ts";

export const routes = Router();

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
  if (live.scanning || signingIn) return res.status(409).json({ error: "Wait for the scan or sign-in to finish first" });
  signingIn = true;
  try {
    if (store.connection !== "known" || store.currentNetworkId !== id) throw new Error("Connect to this network first");
    await requireSameNetwork(id);
    const { gateway } = await localNetwork();
    if (!gateway) throw new Error("Couldn’t find the router’s address");
    const result = await act(adapter, gateway);
    if (!live.closing) res.json(result);
  } catch (e) {
    if (!live.closing) res.status(502).json({ error: (e as Error).message });
  } finally {
    signingIn = false;
  }
}

routes.post("/api/networks/:id/router-certificate", (req, res) =>
  withRouter(req.params.id, res, async (adapter, gateway): Promise<RouterCertificate> => {
    const certificate = await routerCertificate(adapter, gateway);
    return { ...certificate, known: routerLogins.knows(req.params.id, certificate.fingerprint) };
  }),
);

// The fingerprint is the certificate the person agreed to. The password isn't sent to a router with any other
routes.post("/api/networks/:id/router-login", signInLimit, (req, res) => {
  const { username, password, fingerprint } = req.body ?? {};
  const text = (v: unknown, max: number): v is string => typeof v === "string" && v.length > 0 && v.length <= max;
  if (!text(username, 64) || !text(password, 128)) return res.status(400).json({ error: "Enter the router’s username and password" });
  if (!text(fingerprint, 100)) return res.status(400).json({ error: "Check the router’s certificate first" });
  const id = String(req.params.id);
  return withRouter(id, res, async (adapter, gateway) => {
    const login = { username, password };
    await checkLogin(adapter, gateway, login, fingerprint);
    await routerLogins.save(id, login, fingerprint);
    if (!live.closing) publishState();
    return { ok: true };
  });
});

routes.delete("/api/networks/:id/router-login", (req, res) => {
  if (!routerLogins.remove(req.params.id)) return res.status(404).json({ error: "There’s no saved password" });
  publishState();
  res.json({ ok: true });
});
