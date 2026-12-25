import type { LineReading, RouterAdapter, Traffic } from "../../server/routers/adapter.ts";
import type { DeviceLink } from "../../shared/types.ts";

/** A made-up copy of a router's pages, and what its adapter should make of them. tests/routers.test.ts checks every one. */
export interface RouterSample {
  adapter: RouterAdapter;
  model: string;
  /** Every page the adapter reads, by path. Keep the real layout, but make up every name and address */
  pages: Record<string, string>;
  /** For a router that sends browsers on to a name: which page does, where to, and what it has there. A line's page is one of these too */
  named?: { name: string; sentFrom: string; sentTo: string; pages: Record<string, string> };
  /** Which of those hold the list of devices. Empty if the adapter has none */
  devicePages: string[];
  /** Null if the adapter asks for estimates instead */
  devices: Record<string, DeviceLink> | null;
  /** For an adapter that reads the line to the provider: its page, and what it should make of it */
  line?: { page: string; text: string; reading: LineReading; /** If it counts data too */ traffic?: Traffic };
}

/** A documentation MAC address, which can't belong to a real device */
export const mac = (n: number) => `00:00:5e:00:53:${n.toString(16).padStart(2, "0")}`;
