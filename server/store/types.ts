import type { DeviceKind, PresenceNotify } from "../../shared/types.ts";

export interface KnownDevice {
  mac: string;
  firstSeen: string;
  lastSeen: string;
  lastIp: string;
  trusted: boolean;
  nickname: string | null;
  hostname?: string | null;
  upnpName?: string | null;
  /** Seen on this network before. Without it the device is new here, even if it's known from another network. */
  seenHere?: boolean;
  /** Whether it still needs someone to look at it, as a device that joined later. Null if it was there from the start */
  review?: "needed" | "done" | null;
  /** Your own choice of type */
  kind?: DeviceKind | null;
  note?: string | null;
  /** Your choice of alerts on this network. Null follows the network's setting */
  notify?: PresenceNotify | null;
}

/**
 * What a scan found about its network. The router and address range decide which network it is. The Wi-Fi name (only
 * known when the user has turned that on) and the router's own name are labels.
 */
export interface NetworkIdentity {
  routerMac: string | null;
  cidr: string;
  wifiName: string | null;
  routerName: string | null;
}
