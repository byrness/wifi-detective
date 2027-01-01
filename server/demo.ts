import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { startServer } from "./app.ts";
import { analyze, classifyDevice, deviceRiskScore } from "./scanner/analyze.ts";
import { store, type KnownDevice, type NetworkIdentity } from "./store.ts";
import type { DeepScanResult, Delay, Device, NetworkInfo, OpenPort, WifiBand } from "../shared/types.ts";
import type { OnNetwork, Stayed } from "./store/on-network.ts";

/** The demo makes its networks up, so there is nothing to check */
const on = (id: string) => ({ id }) as OnNetwork;

/*
 * The dashboard with a made-up home network, for screenshots and for trying the app without scanning. Nothing here
 * describes a real network: addresses are reserved for documentation (192.0.2.x, 198.51.100.x), MAC addresses use
 * the documentation prefix 00:00:5e:00:53 or are marked private, and names are invented. Scanning is turned off,
 * and the data lives in a temporary folder that's deleted when the server stops.
 *
 *   pnpm demo     then open http://127.0.0.1:4550
 */

const port = Number(process.env.PORT ?? 4550);
const root = path.resolve(import.meta.dirname, "..");
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "wifi-detective-demo-"));

const DAY = 86_400_000;
const now = Date.now();
const at = (daysAgo: number) => new Date(now - daysAgo * DAY).toISOString();

const NEARBY = ["149 (5GHz, 80MHz)", "36 (5GHz, 80MHz)", "44 (5GHz, 80MHz)", "1 (2GHz, 20MHz)", "6 (2GHz, 20MHz)", "11 (2GHz, 20MHz)"].map((channel) => ({ security: "WPA2 Personal", channel, signalDbm: null }));

const p = (port: number, service: string, extra: Partial<OpenPort> = {}): OpenPort => ({ port, service, ...extra });

interface Spec {
  mac: string;
  last: number;
  host?: string;
  vendor?: string;
  nickname?: string;
  trusted?: boolean;
  ports?: OpenPort[];
  upnp?: Device["upnp"];
  onvif?: Device["onvif"];
  mdns?: string[];
  ttl?: number;
  os?: string;
  self?: boolean;
  ipv6?: string[];
  /** Bars out of 5 and GHz, or "cable" */
  link?: [bars: number, ghz: 2.4 | 5] | "cable";
  /** An estimate, for a router that doesn't share signal */
  replies?: [strength: "strong" | "fair" | "weak", reading: string];
  /** Scans (by number) it was seen in; all of them if missing */
  seen?: (scan: number) => boolean;
  /** Scans it was listed in without replying */
  quiet?: (scan: number) => boolean;
  /** Ports by scan number, for issues that come and go */
  portsAt?: (scan: number) => OpenPort[];
}

const HOME_ROUTER = "00:00:5e:00:53:01";
const HOME: Spec[] = [
  { mac: HOME_ROUTER, last: 1, host: "router", vendor: "Example Networks", trusted: true, ttl: 64, upnp: { friendlyName: "Home router", manufacturer: "Example Networks", model: "EX-3000", igd: true }, ipv6: ["fe80::1"], ports: [p(53, "DNS"), p(80, "HTTP"), p(443, "HTTPS")] },
  { mac: "00:00:5e:00:53:0a", last: 10, host: "Demo-MacBook", vendor: "Apple, Inc.", trusted: true, self: true, os: "macOS (this computer)", link: [5, 5] },
  { mac: "a2:00:5e:00:53:0b", last: 11, nickname: "Sam's phone", trusted: true, link: [4, 5], ttl: 64, mdns: ["_companion-link._tcp"] },
  { mac: "00:00:5e:00:53:0c", last: 20, host: "living-room-tv", vendor: "Example Displays", nickname: "Living room TV", trusted: true, link: [3, 5], ttl: 64, mdns: ["_airplay._tcp", "_googlecast._tcp"], ports: [p(8001, "TV remote API"), p(8008, "Cast")] },
  { mac: "00:00:5e:00:53:0d", last: 21, host: "kitchen-speaker", vendor: "Example Audio", nickname: "Kitchen speaker", trusted: true, link: [4, 2.4], ttl: 64, mdns: ["_raop._tcp", "_spotify-connect._tcp"], ports: [p(1400, "Speaker control")] },
  { mac: "00:00:5e:00:53:0e", last: 30, host: "office-printer", vendor: "Example Printers", trusted: false, link: [3, 2.4], ttl: 255, mdns: ["_ipp._tcp", "_printer._tcp"], ports: [p(23, "Telnet", { banner: "Printer login:" }), p(80, "HTTP"), p(631, "IPP"), p(9100, "Raw printing")] },
  { mac: "00:00:5e:00:53:0f", last: 31, host: "front-door-cam", vendor: "Example Cameras", nickname: "Front door camera", trusted: true, link: [1, 5], ttl: 64, ipv6: ["fe80::f", "2001:db8::f"], ports: [p(80, "HTTP", { ipv6: "also" }), p(554, "RTSP")] },
  // Its name and maker say nothing. What it says over ONVIF gives it away, and so does its video port
  { mac: "00:00:5e:00:53:16", last: 32, host: "device-5316", vendor: "Example Wireless", link: [4, 2.4], ttl: 64, onvif: { video: true, name: "IP Camera", model: "EX-C200" }, ports: [p(80, "HTTP"), p(554, "RTSP")] },
  { mac: "00:00:5e:00:53:10", last: 40, host: "nas", vendor: "Example Storage", nickname: "Photo storage", trusted: true, link: "cable", ttl: 64, mdns: ["_smb._tcp"], portsAt: (s) => [p(443, "HTTPS"), p(445, "SMB"), ...(s >= 4 ? [p(21, "FTP", { product: "vsftpd", version: "3.0.5", source: "nmap" as const })] : [])] },
  { mac: "00:00:5e:00:53:11", last: 50, host: "family-pc", vendor: "Example Computers", trusted: true, link: "cable", ttl: 128, os: "Windows", portsAt: (s) => [p(445, "SMB"), ...(s < 7 ? [p(3389, "Remote Desktop")] : []), ...(s < 2 ? [p(5900, "VNC")] : [])] },
  { mac: "00:00:5e:00:53:12", last: 60, host: "smart-plug-2f", vendor: "Example IoT", nickname: "Lamp plug", trusted: true, link: [2, 2.4], ttl: 255, mdns: ["_hap._tcp"] },
  { mac: "00:00:5e:00:53:13", last: 61, host: "game-console", vendor: "Example Games", trusted: true, link: [5, 5], ttl: 64, quiet: (s) => s === 7 },
  { mac: "e6:00:5e:00:53:14", last: 77, ttl: 64, seen: (s) => s === 7 },
  { mac: "c2:00:5e:00:53:15", last: 80, host: "tablet", nickname: "Kitchen tablet", trusted: true, ttl: 64, seen: (s) => s < 6 && s !== 3 },
];

const UPSTAIRS_ROUTER = "00:00:5e:00:53:21";
const UPSTAIRS: Spec[] = [
  { mac: UPSTAIRS_ROUTER, last: 1, host: "mesh", vendor: "Example Mesh", trusted: true, ttl: 64, upnp: { friendlyName: "Mesh point" }, ports: [p(80, "HTTP"), p(443, "HTTPS")] },
  { mac: "00:00:5e:00:53:0a", last: 10, host: "Demo-MacBook", vendor: "Apple, Inc.", trusted: true, self: true, os: "macOS (this computer)" },
  { mac: "00:00:5e:00:53:22", last: 20, host: "study-printer", vendor: "Example Printers", trusted: true, replies: ["weak", "25% of replies lost"], ttl: 255, ports: [p(631, "IPP")] },
];

function network(cidrBase: string, gateway: string, ssid: string, home: boolean): NetworkInfo {
  return {
    interface: "en0",
    ip: `${cidrBase}.10`,
    mac: "00:00:5e:00:53:0a",
    netmask: "255.255.255.0",
    cidr: `${cidrBase}.0/24`,
    gateway,
    dnsServers: [gateway],
    publicIp: "203.0.113.24",
    ipv6: { enabled: true, global: true },
    portForwards: home
      ? [
          { protocol: "UDP", externalPort: 3074, ip: "192.0.2.61", internalPort: 3074, enabled: true, description: "Example Games online play" },
          { protocol: "TCP", externalPort: 5001, ip: "192.0.2.40", internalPort: 443, enabled: true, description: "Photo storage remote access" },
        ]
      : null,
    wifi: { connected: true, ssid, security: "WPA2/WPA3 Personal", phyMode: "802.11ax", channel: ssid === "Example Upstairs" ? "4 (2GHz, 40MHz)" : "149 (5GHz, 80MHz)", signalDbm: -52, noiseDbm: -94, txRate: 864, nearbyNetworks: NEARBY },
  };
}

/** Saves one scan the way runScan does: devices are judged against what's already known on that network. */
function record(specs: Spec[], scan: number, when: string, cidrBase: string, routerMac: string, routerName: string, ssid: string) {
  const net = network(cidrBase, `${cidrBase}.1`, ssid, routerMac === HOME_ROUTER);
  net.routerDetails =
    routerMac === HOME_ROUTER
      ? { model: "EX-3000", readAt: when }
      : { model: "Example Mesh", readAt: when, estimated: true, note: { tone: "info", text: "This router doesn’t share how well it hears each device, so this is a best effort based on how reliably devices reply to this Mac. Battery devices can look worse than they are, because they nap to save power." } };
  const identity: NetworkIdentity = { routerMac, cidr: net.cidr, wifiName: null, routerName };
  const known = store.knownOn(identity);
  const devices: Device[] = specs
    .filter((s) => s.seen?.(scan) ?? true)
    .map((s) => {
      const k = known[s.mac];
      const base = {
        mac: s.mac,
        ip: `${cidrBase}.${s.last}`,
        ipv6: s.ipv6 ?? [],
        hostname: s.host ?? null,
        vendor: s.vendor ?? null,
        randomizedMac: /^.[26ae]/.test(s.mac),
        isGateway: s.mac === routerMac,
        isSelf: !!s.self,
        openPorts: s.portsAt?.(scan) ?? s.ports ?? [],
        upnp: s.upnp,
        onvif: s.onvif,
        mdnsServices: s.mdns ?? [],
        link: s.replies ? { type: null, band: null, strength: s.replies[0], reading: s.replies[1], estimated: true } : !s.link ? undefined : s.link === "cable" ? { type: "ethernet" as const, band: null, strength: null, reading: null } : { type: "wifi" as const, band: `${s.link[1]} GHz`, strength: s.link[0] <= 2 ? ("weak" as const) : s.link[0] === 3 ? ("fair" as const) : ("strong" as const), reading: `${s.link[0]} of 5 bars` },
        ttl: s.self ? null : (s.ttl ?? null),
        osGuess: s.os ?? (s.ttl === 128 ? "Windows" : s.ttl === 255 ? "Embedded device (printer, camera or network gear)" : s.ttl ? "Linux / Unix-like — includes Android, macOS and most smart-home gadgets" : null),
        netbiosName: null,
        snmp: null,
        firstSeen: k?.seenHere ? k.firstSeen : when,
        lastSeen: s.quiet?.(scan) && k?.seenHere ? k.lastSeen : when,
        mayBeOffline: s.quiet?.(scan),
        trusted: s.trusted ?? false,
        nickname: s.nickname ?? null,
        isNew: !k?.seenHere || k.review === "needed",
      };
      return { ...base, kind: classifyDevice(base), riskScore: 0 };
    });
  const { findings, score } = analyze([], net, devices, store.hasPriorScanOn(identity));
  for (const d of devices) d.riskScore = deviceRiskScore(d.mac, findings);
  const knownNow: Record<string, KnownDevice> = Object.fromEntries(
    devices.map((d) => [d.mac, { mac: d.mac, firstSeen: known[d.mac]?.firstSeen ?? when, lastSeen: d.lastSeen, lastIp: d.ip, trusted: d.trusted, nickname: d.nickname, hostname: d.hostname, upnpName: d.upnp?.friendlyName ?? null }]),
  );
  const started = new Date(Date.parse(when) - 41_000).toISOString();
  store.recordScan(
    {} as Stayed,
    { id: `demo-${routerMac}-${scan}`, networkId: "", startedAt: started, finishedAt: when, durationMs: 41_000, network: net, devices, findings, resolvedFindings: [], nmapUsed: true, score },
    knownNow,
    identity,
  );
}

/** Ten days of signal readings from a laptop that's closed overnight, and speed tests over a few months */
function recordHealth(networkId: string) {
  const MINUTES = 60_000;
  const wave = (t: number, minutes: number) => Math.sin((t / (minutes * MINUTES)) * 2 * Math.PI);
  for (let ago = 10 * DAY; ago >= 0; ago -= (ago > 2 * DAY ? 60 : 10) * MINUTES) {
    const t = now - ago;
    const hour = new Date(t).getHours();
    if (hour < 7) continue;
    const awayFromRouter = hour >= 14 && hour < 17 ? 18 : 0;
    store.saveSignal(on(networkId), new Date(t).toISOString(), Math.round(-53 - awayFromRouter + 4 * wave(t, 170) + 2 * wave(t, 47)));
  }
  // The router's running totals. It restarted 12 days ago, and the laptop reading them sleeps at night
  const restarted = now - 12 * DAY - 5 * 3_600_000;
  let [received, sent] = [310e9, 41e9];
  let after = false;
  for (let ago = 31 * 24; ago >= 0; ago--) {
    const t = now - ago * 60 * MINUTES;
    const hour = new Date(t).getHours();
    if (!after && t > restarted) [received, sent, after] = [0, 0, true];
    const busy = hour >= 18 && hour < 23 ? 4.2 : hour >= 8 ? 1.1 : 0.12;
    received += busy * 1e9 * (1 + 0.45 * wave(t, 1700) + 0.3 * wave(t, 410));
    sent += (0.12 + busy * 0.09) * 1e9 * (1 + 0.5 * wave(t, 900));
    if (hour < 2 || hour >= 7 || ago === 0)
      store.saveUsage(on(networkId), { at: new Date(t).toISOString(), router: "EX-3000", startedAt: new Date(after ? restarted : now - 60 * DAY).toISOString(), received: Math.round(received), sent: Math.round(sent) });
  }
  const tests = [
    [150, 118, 11.6, 23, 164, -55],
    [96, 121, 11.2, 22, 151, -53],
    [40, 116, 11.9, 24, 170, -58],
    [26, 229, 20.8, 20, 104, -56],
    [19, 241, 21.7, 18, 92, -53],
    [13, 187, 20.3, 21, 138, -63],
    [8, 238, 21.4, 19, 96, -54],
    [4, 91, 18.2, 24, 412, -72],
    [0.1, 246, 22.1, 18, 88, -52],
  ] as const;
  for (const [daysAgo, downMbps, upMbps, idleMs, busyMs, signalDbm] of tests)
    store.saveSpeedTest(on(networkId), { at: at(daysAgo), downMbps, upMbps, idleMs, busyMs, signalDbm, bytesUsed: Math.round(downMbps * 2e6) });
  const d = (ms: number, lostPct = 0) => ({ ms, lostPct });
  const line = { provider: "Example Fiber", router: "EX-3000", up: true, newErrors: 0 };
  store.saveConnectionCheck(on(networkId), { at: at(8), quiet: { router: d(4), internet: d(17) }, busy: { router: d(9), internet: d(48) }, signalDbm: -54, line });
  store.saveConnectionCheck(on(networkId), { at: at(4), quiet: { router: d(38, 13), internet: d(61, 13) }, busy: { router: d(160, 17), internet: d(214, 21) }, signalDbm: -72, line });
  store.saveConnectionCheck(on(networkId), { at: at(3.9), quiet: { router: d(5), internet: d(18) }, busy: null, signalDbm: -55, line });
  store.saveConnectionCheck(on(networkId), { at: at(0.1), quiet: { router: d(4), internet: d(16) }, busy: { router: d(11), internet: d(138) }, signalDbm: -52, line });
  const room = (daysAgo: number, name: string, signalDbm: number, router: Delay, internet: Delay, band: WifiBand, speed: [number, number] | null) =>
    store.saveRoomCheck(on(networkId), {
      at: at(daysAgo),
      room: name,
      signalDbm,
      lowestDbm: signalDbm - 3,
      noiseDbm: -94,
      band,
      quiet: { router, internet },
      speed: speed && { downMbps: speed[0], upMbps: speed[1] },
    });
  room(6, "Bedroom", -79, d(31, 13), d(52, 13), "5 GHz", null);
  room(1.02, "Living room", -48, d(4), d(16), "5 GHz", [243, 21.9]);
  room(1.01, "Kitchen", -61, d(5), d(18), "5 GHz", null);
  room(1, "Bedroom", -69, d(8), d(21), "5 GHz", [96, 18.4]);
  room(0.99, "Garage", -81, d(44, 17), d(63, 21), "2.4 GHz", [14, 6.2]);
}

/** A visitor's phone that comes by in the afternoon, and a laptop that sleeps, so some comings and goings weren't seen */
function recordVisits(networkId: string) {
  const MINUTE = 60_000;
  store.setPresence(networkId, { minutes: 2 });
  const VISITOR = "e6:00:5e:00:53:14";
  const TABLET = "c2:00:5e:00:53:15";
  const midnight = new Date(now).setHours(0, 0, 0, 0);
  for (let t = midnight - 4 * DAY; t <= now; t += 5 * MINUTE) {
    const hour = new Date(t).getHours();
    if (hour < 7) continue;
    const day = Math.round((t - midnight) / DAY - 0.5);
    const heard = new Map<string, number>([["a2:00:5e:00:53:0b", t]]);
    if ((day === -3 || day === -1) && hour >= 16 && hour < 18) heard.set(VISITOR, t);
    if (now - t < 2 * 60 * MINUTE) heard.set(VISITOR, t);
    if (day === -4 || (day === -2 && hour >= 19)) heard.set(TABLET, t);
    store.savePresence(on(networkId), { at: t, heard, unsure: new Set() });
  }
}

function printerDeepScan(): DeepScanResult {
  const finished = at(0.05);
  return {
    mac: "00:00:5e:00:53:0e",
    ip: "192.0.2.30",
    startedAt: new Date(Date.parse(finished) - 152_000).toISOString(),
    finishedAt: finished,
    durationMs: 152_000,
    ping: { sent: 20, received: 20, lossPct: 0, minMs: 2.1, avgMs: 3.4, maxMs: 7.9, jitterMs: 1.2, ttl: 255, duplicates: 0 },
    osGuess: "Embedded device (printer, camera or network gear)",
    openTcp: [
      p(23, "Telnet", { banner: "Printer login:" }),
      p(80, "HTTP", { product: "Embedded web server", source: "nmap" }),
      p(443, "HTTPS"),
      p(515, "LPD"),
      p(631, "IPP", { product: "CUPS", version: "2.4", source: "nmap" }),
      p(9100, "Raw printing"),
    ],
    udp: [
      { port: 161, service: "SNMP", detail: "Answers with the default “public” community" },
      { port: 5353, service: "mDNS", detail: "Announces itself as a printer" },
    ],
    names: [
      // Two from one source, as real devices often have
      { source: "mDNS", name: "office-printer.local" },
      { source: "mDNS", name: "office-printer-2.local" },
      { source: "SNMP", name: "Example Printers LaserJet 400" },
    ],
    insights: [
      { label: "What it is", text: "A network laser printer, going by its name, its printing ports and how it answers.", tone: "neutral" },
      { label: "Telnet", text: "Telnet is open with a login prompt. Anyone on your network can try passwords on it.", tone: "bad" },
      { label: "SNMP", text: "It shares its details with anyone who asks using the default community name.", tone: "warn" },
      { label: "Connection", text: "Every ping answered, in 3 ms on average.", tone: "good" },
    ],
    findings: [
      {
        id: "snmp-public:00:00:5e:00:53:0e",
        severity: "medium",
        category: "service",
        title: "SNMP answers to the default “public” community on office-printer",
        detail: "192.0.2.30:161 reveals system details to anyone on the network: Example Printers LaserJet 400",
        recommendation: "Disable SNMP or change the community string; prefer SNMPv3.",
        deviceMac: "00:00:5e:00:53:0e",
        subject: "office-printer",
      },
    ],
  };
}

try {
  const server = await startServer({ port, dataDir, accessKey: null, distDir: path.join(root, "dist"), demo: true });
  const days = [9, 8, 7, 6, 5, 3, 2, 0.08];
  for (const [i, d] of [10, 9].entries()) record(UPSTAIRS, i, at(d), "198.51.100", UPSTAIRS_ROUTER, "Mesh point", "Example Upstairs");
  for (const [i, d] of days.entries()) record(HOME, i, at(d), "192.0.2", HOME_ROUTER, "Home router", "Example Home");
  const home = store.lastScan!.networkId;
  store.saveDeepResult(on(home), printerDeepScan());
  recordHealth(home);
  recordVisits(home);
  store.acceptFinding(home, "port:00:00:5e:00:53:0f:554", "Needed to view it from the TV. It has a strong password.");
  store.updateDevice("00:00:5e:00:53:10", { note: "In the hall cupboard. Backs up every night." }, home);
  for (const n of store.networks) store.renameNetwork(n.id, n.routerMac === HOME_ROUTER ? "Home" : "Upstairs");

  console.log(`\n  🔍 Wi-Fi Detective demo, with made-up data, running at ${server.url}\n`);
  const stop = () => {
    server.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
} catch (e) {
  fs.rmSync(dataDir, { recursive: true, force: true });
  throw e;
}
