import type { RouterAdapter } from "../../server/routers/adapter.ts";
import type { DeviceLink } from "../../shared/types.ts";

/** A made-up copy of a router's pages, and what its adapter should make of them. tests/routers.test.ts checks every one. */
export interface RouterSample {
  adapter: RouterAdapter;
  model: string;
  /** Every page the adapter reads, by path. Keep the real layout, but make up every name and address */
  pages: Record<string, string>;
  /** Which of those hold the list of devices */
  devicePages: string[];
  devices: Record<string, DeviceLink>;
}

/** A documentation MAC address, which can't belong to a real device */
export const mac = (n: number) => `00:00:5e:00:53:${n.toString(16).padStart(2, "0")}`;
