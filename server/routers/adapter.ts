import type { DeviceLink } from "../../shared/types.ts";
import type { RouterClient } from "./client.ts";

/**
 * Support for one kind of router. Everything specific to it (its pages, wording and quirks) stays in its adapter, and
 * the rest of the app only sees the types in shared/types.ts. CONTRIBUTING.md explains how to add one.
 */
export interface RouterAdapter {
  /** The routers it covers, for people to read, such as "AT&T BGW320" */
  name: string;

  /**
   * The router's model if this adapter supports it, or null. This runs on every network that's scanned, so ask for as
   * little as possible, and be strict: a router that only looks similar should get null.
   */
  detect(router: RouterClient): Promise<string | null>;

  /**
   * How each connected device is linked, by MAC address. Leave out devices that aren't connected now. Null means the
   * list couldn't be read or understood, which is different from an empty one.
   */
  readDevices?(router: RouterClient): Promise<Map<string, DeviceLink> | null>;
}
