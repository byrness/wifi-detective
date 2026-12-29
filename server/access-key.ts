import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Router, type Request, type RequestHandler } from "express";

/**
 * Only the dashboard may use the API. Without this, any program on this Mac could ask it for the map of the network,
 * even one macOS doesn't let onto the network itself. The Mac app makes a new key each time it opens and adds it to its
 * own window's requests. In a browser, a link with the key puts it in a cookie.
 */

export const KEY_HEADER = "x-wifi-detective-key";

/** Null in the demo, which has nothing private in it */
let current: string | null = null;
export const setAccessKey = (key: string | null) => void (current = key);

export const newKey = () => randomBytes(32).toString("base64url");

/**
 * Browser mode's key. It's kept, so restarting the server doesn't lock out a dashboard that's already open. A program
 * that can read this file can read the database beside it, so keeping it gives nothing away.
 */
export function savedKey(dataDir: string): string {
  const file = path.join(dataDir, "dashboard-key");
  try {
    const key = fs.readFileSync(file, "utf8").trim();
    if (/^[\w-]{43}$/.test(key)) return key;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  const key = newKey();
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  fs.rmSync(file, { force: true }); // so the new one can't take over looser access
  fs.writeFileSync(file, `${key}\n`, { mode: 0o600 });
  return key;
}

const digest = (text: string) => createHash("sha256").update(text).digest();
const isKey = (given: unknown, key: string) => typeof given === "string" && timingSafeEqual(digest(given), digest(key));

/** Cookies are shared between ports, so each key has a name of its own */
const cookieName = (key: string) => `wifi-detective-${digest(key).toString("hex").slice(0, 8)}`;

function cookie(req: Request, name: string): string | undefined {
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const at = part.indexOf("=");
    if (part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
}

export const openRoute = Router();
// The link shown in Terminal. Under /api so that it also works through the development server
openRoute.get("/api/open", (req, res) => {
  if (current) {
    if (!isKey(req.query.key, current)) return res.status(403).type("text").send("This link is out of date. Use the one Wi-Fi Detective shows in Terminal.");
    res.cookie(cookieName(current), current, { httpOnly: true, sameSite: "strict", path: "/api", maxAge: 365 * 86_400_000 });
  }
  res.redirect("/");
});

export const requireKey: RequestHandler = (req, res, next) => {
  if (!current || isKey(req.headers[KEY_HEADER], current) || isKey(cookie(req, cookieName(current)), current)) return next();
  res.status(401).json({ error: "Open the dashboard with the link Wi-Fi Detective shows in Terminal." });
};
