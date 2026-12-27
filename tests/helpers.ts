import type { OnNetwork, Stayed } from "../server/store/on-network.ts";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after } from "node:test";
import type { Device, Finding, NetworkInfo, Severity } from "../shared/types.ts";

/** Addresses here are reserved for documentation, so they can't belong to a real network. */
export const ROUTER = "00:00:5e:00:53:01";
export const PRINTER = "00:00:5e:00:53:02";

export function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wifi-detective-test-"));
  after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

export const network = (over: Partial<NetworkInfo> = {}): NetworkInfo => ({
  interface: "en0",
  ip: "192.0.2.10",
  mac: null,
  netmask: "255.255.255.0",
  cidr: "192.0.2.0/24",
  gateway: "192.0.2.1",
  dnsServers: ["192.0.2.1"],
  publicIp: null,
  wifi: null,
  ...over,
});

export const wifi = (security: string | null, over: Partial<NonNullable<NetworkInfo["wifi"]>> = {}): NetworkInfo["wifi"] => ({
  connected: true,
  ssid: null,
  security,
  phyMode: null,
  channel: null,
  signalDbm: -50,
  noiseDbm: null,
  txRate: null,
  nearbyNetworks: [],
  ...over,
});

/** An ordinary, identified device with nothing wrong with it. */
export const device = (over: Partial<Device> = {}): Device => ({
  mac: PRINTER,
  ip: "192.0.2.2",
  hostname: "device.example",
  vendor: "Example Corp",
  randomizedMac: false,
  isGateway: false,
  isSelf: false,
  openPorts: [],
  mdnsServices: [],
  kind: "unknown",
  ttl: 64,
  osGuess: null,
  netbiosName: null,
  snmp: null,
  firstSeen: "2026-01-01T10:00:00.000Z",
  lastSeen: "2026-01-01T10:00:00.000Z",
  trusted: false,
  nickname: null,
  isNew: false,
  riskScore: 0,
  ...over,
});

export const ports = (...list: number[]) => list.map((port) => ({ port, service: "example" }));

export const finding = (severity: Severity, over: Partial<Finding> = {}): Finding => ({
  id: `example:${severity}`,
  severity,
  category: "service",
  title: "Example",
  detail: "Example",
  recommendation: "Example",
  ...over,
});

/** Stand-ins for the checks that the Mac is on a network, which tests save to directly */
export const on = (id: string) => ({ id }) as OnNetwork;
export const stayed = {} as Stayed;
