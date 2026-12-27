import type { LineReading, RouterAdapter } from "./adapter.ts";
import type { RouterClient } from "../net/router-client.ts";

/**
 * Cisco Meraki's MX security gateways. Their status page needs no password, but it has no list of devices: that's only
 * in Meraki's online dashboard, so connections are estimated instead.
 */
export const merakiMx: RouterAdapter = {
  name: "Cisco Meraki MX",

  async detect(router) {
    const model = (await status(router))?.config?.product_model;
    return typeof model === "string" && /^MX\d{2,3}[A-Z]{0,3}$/.test(model) ? `Meraki ${model}` : null;
  },

  estimate: true,
  note: {
    tone: "info",
    text: "Meraki only lists devices in its online dashboard, so this is a best effort based on how reliably devices reply to this Mac. Phones and other battery devices can look worse than they are, because they nap to save power.",
  },

  line: {
    // Any provider can be plugged in, and it doesn't say which
    provider: null,
    async read(router) {
      return parseLine((await status(router))?.connection_state);
    },
  },
};

type Json = Record<string, unknown>;
const isRecord = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

/** Its front page sends everyone to a name made from its MAC address, which its certificate is for. */
async function status(router: RouterClient): Promise<{ config: Json | null; connection_state: Json | null } | null> {
  const page = URL.parse((await router.redirect("/")) ?? "");
  if (page?.protocol !== "https:" || !/^[0-9a-f]{12}\.devices\.meraki\.direct$/.test(page.hostname)) return null;
  const text = await router.getNamed({ name: page.hostname, port: Number(page.port || 443) }, "/index.json");
  if (text === null) return null;
  try {
    const all: unknown = JSON.parse(text);
    if (!isRecord(all)) return null;
    return { config: isRecord(all.config) ? all.config : null, connection_state: isRecord(all.connection_state) ? all.connection_state : null };
  } catch {
    return null;
  }
}

function parseLine(state: Json | null | undefined): LineReading | null {
  if (typeof state?.inet !== "boolean") return null;
  const uplinks = Array.isArray(state.wired_uplinks) ? state.wired_uplinks.filter(isRecord) : [];
  const ports = uplinks.flatMap(({ name, link, inet }) =>
    typeof name === "string" && name && typeof link === "boolean" && typeof inet === "boolean"
      ? [{ name: name.slice(0, 40), state: !link ? ("unplugged" as const) : inet ? ("up" as const) : ("offline" as const) }]
      : [],
  );
  return { up: state.inet || ports.some((p) => p.state === "up"), errors: null, ports };
}
