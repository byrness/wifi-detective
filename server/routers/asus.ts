import type { DeviceLink } from "../../shared/types.ts";
import type { RouterAdapter } from "./adapter.ts";
import { SignInError } from "./session.ts";

/** The router answers its own phone app in JSON, and tells it apart from a browser by this name */
const APP = { "User-Agent": "asusrouter-WiFiDetective-DUTUtil-1.0.0" };
const DEVICES = "/appGet.cgi?hook=get_clientlist()";

/** ASUS routers. Their login page gives the model, and everything else needs the router's own password. */
export const asus: RouterAdapter = {
  name: "ASUS",

  async detect(router) {
    const page = await router.get("/Main_Login.asp");
    if (!page || !/<title>ASUS Login<\/title>/.test(page)) return null;
    const model = /class="prod_madelName">\s*([A-Za-z0-9][\w+. -]{2,30}?)\s*</.exec(page)?.[1];
    return model ? `ASUS ${model}` : null;
  },

  signIn: {
    models: /^ASUS /,
    port: 8443,
    headers: APP,
    signOutPath: "/Logout.asp",
    noSecureAddress:
      "The router’s secure address didn’t answer, so your password wasn’t sent. On the router’s own page, look under Administration › System and set the authentication method to HTTPS or BOTH, with port 8443.",
    async open(router, { username, password }) {
      const authorization = Buffer.from(`${username}:${password}`, "utf8").toString("base64");
      const reply = json(await router.post("/login.cgi", { login_authorization: authorization }, APP));
      const token = reply?.asus_token;
      if (typeof token === "string" && /^[\w-]{8,128}$/.test(token)) return { ...APP, Cookie: `asus_token=${token}` };
      switch (Number(reply?.error_status)) {
        case 2:
        case 3:
          throw new SignInError("The router didn’t accept that username and password.", { final: true });
        case 7:
          throw new SignInError("The router has paused sign-ins after too many wrong passwords. Wait a few minutes, then sign in again under Settings.", { final: true });
        case 9:
          throw new SignInError("Someone else is signed in to the router, and it only allows one person at a time.");
        case 10:
          throw new SignInError("The router wants a captcha. Sign in on the router’s own page once, then sign in again under Settings.", { final: true });
        case 11:
          throw new SignInError("The router wants a new password to be set first, on its own page.", { final: true });
        default:
          // Not trying again on its own, because an answer that isn't understood may still count as a wrong password
          throw new SignInError("The router answered in a way this app doesn’t understand, so it won’t try again by itself.", { final: true, unclear: true });
      }
    },
  },

  async readDevices(router) {
    const page = await router.get(DEVICES);
    return page === null ? null : parseDevices(page);
  },

  estimate: true,
  note: {
    tone: "info",
    text: "ASUS routers only share how well they hear each device after signing in, so this is a best effort based on how reliably devices reply to this Mac. For the router’s own readings, sign in to it under Settings in the Mac app.",
  },
};

/** 3 is a second 5 GHz radio on some models and the only one on others. 4 and 5 are 6 GHz. */
const BANDS: Record<string, string> = { "1": "2.4 GHz", "2": "5 GHz", "3": "5 GHz", "4": "6 GHz", "5": "6 GHz" };

function parseDevices(page: string): Map<string, DeviceLink> | null {
  const list = json(page)?.get_clientlist;
  if (!isRecord(list) || !Array.isArray(list.maclist)) return null;
  const links = new Map<string, DeviceLink>();
  for (const [mac, d] of Object.entries(list)) {
    // Devices that have left stay listed, with their last signal
    if (!isRecord(d) || typeof d.mac !== "string" || d.isOnline !== "1") continue;
    if (d.isWL === "0") {
      links.set(mac, { type: "ethernet", band: null, strength: null, reading: null });
      continue;
    }
    const band = BANDS[String(d.isWL)];
    if (!band) continue;
    const dbm = /^-\d{1,3}$/.test(String(d.rssi)) ? Number(d.rssi) : null;
    links.set(mac, {
      type: "wifi",
      band,
      strength: dbm === null ? null : dbm < -75 ? "weak" : dbm >= -65 ? "strong" : "fair",
      reading: dbm === null ? null : `${dbm} dBm`,
    });
  }
  return links;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function json(text: string | null): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text ?? "");
    return isRecord(value) ? value : null;
  } catch {
    return null;
  }
}
