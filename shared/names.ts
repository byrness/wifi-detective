import type { Device } from "./types.ts";

/** Names many different devices give themselves, so they say less than the maker does */
const GENERIC_HOST = /^(linux|windows|localhost|unknown|android|espressif|esp_[0-9a-f]+|[0-9a-f]{12})$/i;

export function shortVendor(v: string | null): string | null {
  if (!v) return null;
  const short = v
    .replace(/[,.]?\s*\b(Inc|Ltd|LLC|Co|Corporation|Corp|GmbH|Technologies|Technology|Electronics|BV|Trading|Systems|Computer|Interactive Entertainment|Precision Ind|Solutions and Networks|Communications?)\b.*$/i, "")
    .trim();
  return short || v;
}

export type Named = Pick<Device, "nickname" | "hostname" | "vendor"> & { upnp?: { friendlyName?: string } };

/** What a device says about itself, or null when there's nothing to go on. */
function automaticName(d: Named): string | null {
  if (d.upnp?.friendlyName) return d.upnp.friendlyName;
  if (d.hostname && !GENERIC_HOST.test(d.hostname)) return d.hostname;
  const vendor = shortVendor(d.vendor);
  return vendor ? `${vendor} device` : d.hostname;
}

export const UNNAMED = "Unknown device";

/**
 * What a device is called everywhere: in lists, findings, reports and notifications. A name you gave it always comes
 * first, until you clear it.
 */
export const deviceName = (d: Named): string => d.nickname || automaticName(d) || UNNAMED;

/** The same, for text that stands on its own. A device with no name at all is told apart by its address. */
export const nameInText = (d: Named & Pick<Device, "ip">): string => d.nickname || automaticName(d) || `${UNNAMED} at ${d.ip}`;
