export type Severity = "critical" | "high" | "medium" | "low" | "info";

export interface WifiInfo {
  connected: boolean;
  ssid: string | null; // macOS often redacts this without Location permission
  security: string | null;
  phyMode: string | null;
  channel: string | null;
  signalDbm: number | null;
  noiseDbm: number | null;
  txRate: number | null;
  nearbyNetworks: { security: string | null; channel: string | null; signalDbm: number | null }[];
}

export interface NetworkInfo {
  interface: string;
  ip: string;
  mac: string | null;
  netmask: string;
  cidr: string;
  gateway: string | null;
  dnsServers: string[];
  publicIp: string | null;
  wifi: WifiInfo | null;
  /** Missing on scans saved before IPv6 was checked */
  ipv6?: { enabled: boolean; /** This Mac has an address that works on the internet, so devices here can too */ global: boolean };
  /** Ports the router forwards from the internet, as it lists them over UPnP. Null if it didn't give a list */
  portForwards?: PortForward[] | null;
  /** Where the router's settings page really is, when its usual address leads to a name this Mac can't look up */
  routerPage?: string | null;
  /** Set when the router is a model that lists how its devices are connected. readAt is null if the list couldn't be read */
  routerDetails?: {
    model: string;
    /** Null if it couldn't be read */
    readAt: string | null;
    /** Set when connections were judged by how devices reply, because this router doesn't share their signal */
    estimated?: boolean;
    note?: RouterNote;
  };
}

/** Something to know about what a router's details mean, shown beside them */
export interface RouterNote {
  tone: "info" | "warning";
  text: string;
}

/** How a device is connected, according to the router, or estimated when the router doesn't say */
export interface DeviceLink {
  /** Null if it isn't known */
  type: "wifi" | "ethernet" | null;
  /** For example "5 GHz". Null for a cable, or if it isn't known */
  band: string | null;
  /** How well the router hears it. Null for a cable, or if it isn't known */
  strength: "strong" | "fair" | "weak" | null;
  /** The router's own reading behind that, to show people, such as "2 of 5 bars" or "-71 dBm" */
  reading: string | null;
  /** Set when it's judged by how the device replies, not by its signal */
  estimated?: boolean;
}

/** One port the router passes from the internet to a device here */
export interface PortForward {
  protocol: "TCP" | "UDP";
  externalPort: number;
  ip: string;
  internalPort: number;
  enabled: boolean;
  /** What the program that asked for it calls itself */
  description: string;
}

export interface OpenPort {
  port: number;
  service: string;
  banner?: string;
  /** Structured identification, filled by nmap when available */
  product?: string | null;
  version?: string | null;
  extrainfo?: string | null;
  cpe?: string | null;
  source?: "builtin" | "nmap";
  /** Set when it answers over IPv6: as well as IPv4, or only there */
  ipv6?: "also" | "only";
}

export interface Device {
  mac: string;
  /** Its IPv4 address, or an IPv6 one if that's all it uses */
  ip: string;
  ipv6?: string[];
  hostname: string | null;
  vendor: string | null;
  randomizedMac: boolean;
  isGateway: boolean;
  isSelf: boolean;
  openPorts: OpenPort[];
  upnp?: { friendlyName?: string; manufacturer?: string; model?: string; server?: string; igd?: boolean };
  /** What it says over ONVIF, the standard most IP cameras share */
  onvif?: { video: boolean; name?: string; model?: string };
  mdnsServices: string[];
  /** Missing when the router doesn't say */
  link?: DeviceLink;
  /** The type you chose, or the detected one */
  kind: DeviceKind;
  /** The detected type */
  autoKind?: DeviceKind;
  ttl: number | null;
  osGuess: string | null;
  netbiosName: string | null;
  /** sysDescr returned by SNMP with the default "public" community, if any */
  snmp: string | null;
  // persisted metadata
  firstSeen: string;
  lastSeen: string;
  trusted: boolean;
  nickname: string | null;
  note?: string | null;
  /** Your choice of alerts for this device on this network. Null follows the network's setting */
  notify?: PresenceNotify | null;
  /** Not trusted or reviewed yet, and joined since the network's first scan (or this is its first scan) */
  isNew: boolean;
  /** It didn't answer the latest scan. What's shown is from the last scan that found it */
  offline?: boolean;
  /** The latest scan listed it, but only because macOS remembered it: it didn't reply. What's shown is from the last scan it answered */
  mayBeOffline?: boolean;
  riskScore: number;
}

export type DeviceKind =
  | "router"
  | "computer"
  | "phone"
  | "tv"
  | "speaker"
  | "camera"
  | "printer"
  | "iot"
  | "fitness"
  | "console"
  | "nas"
  | "unknown";

export interface Finding {
  id: string;
  severity: Severity;
  title: string;
  detail: string;
  recommendation: string;
  deviceMac?: string;
  category: "wifi" | "device" | "service" | "network";
  /** When this finding (same id) was first seen in an unbroken run of scans */
  firstSeenAt?: string;
  isNew?: boolean;
  /** The facts this rests on, such as a software version. If they change, accepting it no longer applies */
  basis?: string;
  /** The device name used in the text */
  subject?: string;
  /** Set when it came from a scan of one device, rather than the network scan */
  from?: { scan: "deep" | "privileged"; at: string };
  accepted?: { at: string; note: string | null };
  /** You accepted this before, but its severity or the facts behind it have changed */
  changedSinceAccepted?: boolean;
}

export interface ScanResult {
  id: string;
  /** Which of your networks this scan was of */
  networkId: string;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  network: NetworkInfo;
  devices: Device[];
  findings: Finding[];
  /** Findings present in the previous network scan that are gone now */
  resolvedFindings: Finding[];
  /** Findings you've chosen to live with. They don't count toward the score */
  acceptedFindings: Finding[];
  /** Devices seen on this network before that didn't answer this scan, latest first */
  offlineDevices: Device[];
  nmapUsed: boolean;
  score: number;
}

/** A scan as it's first saved, before it's combined with what else is known */
export type NewScan = Omit<ScanResult, "acceptedFindings" | "offlineDevices">;

export interface ScanProgress {
  phase: string;
  percent: number;
  message: string;
}

export interface ScanHistoryEntry {
  id: string;
  finishedAt: string;
  deviceCount: number;
  score: number;
  findingCounts: Record<Severity, number>;
}

/**
 * One of your networks. Its router and address range decide which network a scan belongs to; nothing else does, so a
 * new name or Wi-Fi name never changes that.
 */
export interface NetworkSummary {
  id: string;
  name: string;
  /** Automatic names (from the router or the Wi-Fi name) can improve; a name you gave is never changed */
  nameSource: "router" | "wifi" | "user";
  /** Wi-Fi names seen with it, oldest first. Only recorded when Wi-Fi names are turned on and macOS allows it */
  wifiNames: string[];
  routerMac: string | null;
  /** What the router calls itself */
  routerName: string | null;
  /** Set once a scan finds a router whose device details can be read */
  routerModel: string | null;
  /** Set when that model shares more after signing in */
  routerSignIn?: { saved: boolean; problem: string | null };
  cidr: string;
  firstSeen: string;
  lastSeen: string;
  scanCount: number;
  /** Hours between automatic scans while this Mac is on it, or 0 for none */
  autoScanHours: AutoScanHours;
  presence: PresenceSettings;
}

export const AUTO_SCAN_HOURS = [0, 1, 6, 24] as const;
export type AutoScanHours = (typeof AUTO_SCAN_HOURS)[number];

/** Minutes between quick checks of who's on a network, or 0 for none */
export const PRESENCE_MINUTES = [0, 1, 2, 5] as const;
export type PresenceMinutes = (typeof PRESENCE_MINUTES)[number];
/** Used when alerts are turned on while checks are off */
export const DEFAULT_PRESENCE_MINUTES = 2 satisfies PresenceMinutes;

/** How long a device has to be silent to count as gone. At least three times the longest wait between checks */
export const GONE_MINUTES = [15, 30, 60] as const;
export type GoneMinutes = (typeof GONE_MINUTES)[number];

export const PRESENCE_NOTIFY = ["off", "joins", "leaves", "both"] as const;
export type PresenceNotify = (typeof PRESENCE_NOTIFY)[number];

/** Noticing devices as they come and go, set for each network */
export interface PresenceSettings {
  minutes: PresenceMinutes;
  /** For devices you haven't trusted, unless a device has its own setting */
  notify: PresenceNotify;
  goneMinutes: GoneMinutes;
}

/** One stretch of time a device was on a network, as far as the quick checks could tell */
export interface Visit {
  startedAt: string;
  /** False when it was already there as checking began, so it may have come earlier */
  sawArrival: boolean;
  /** When it last answered */
  lastAt: string;
  /** "unknown" means it went while nothing was checking, such as when the Mac was asleep */
  state: "here" | "left" | "unknown";
}

/** What happened to one device over this network's scans */
export interface DeviceTimeline {
  /** Every scan since the device was first found, oldest first */
  scans: { at: string; seen: boolean }[];
  /** Latest first */
  events: { at: string; text: string }[];
  /** Latest first. Empty if the quick checks have never seen it */
  visits: Visit[];
}

/** known: on a saved network. new: on a network not scanned yet. offline: on none. vpn: a VPN hides it. checking: not looked yet */
export type ConnectionStatus = "known" | "new" | "offline" | "vpn" | "checking";

/** Whether trust and nicknames apply on every network, or are set for each one */
export type TrustScope = "shared" | "network";

/** Minutes between checks of the Wi-Fi signal, or 0 for none */
export const SIGNAL_MINUTES = [0, 1, 5, 15] as const;
export type SignalMinutes = (typeof SIGNAL_MINUTES)[number];

/** Minutes between readings of how much data the home has used, or 0 for none */
export const USAGE_MINUTES = [0, 15, 30, 60, 360, 1440] as const;
export type UsageMinutes = (typeof USAGE_MINUTES)[number];

/** The longest a scan listens to what one device says about its open ports, in seconds */
export const DEVICE_SECONDS = [10, 30, 60, 120] as const;
export type DeviceSeconds = (typeof DEVICE_SECONDS)[number];

/** The most the Mac app's error log may take up, in MB, smallest first */
export const LOG_MEGABYTES = [1, 5, 10, 25, 50] as const;
export type LogMegabytes = (typeof LOG_MEGABYTES)[number];

/** Something that went wrong in the background, for the dashboard to show */
export interface Problem {
  /** What failed. A command is one the person ran in Terminal */
  kind: "scan" | "deep-scan" | "command";
  message: string;
  /** The device it was about, if it was about one */
  mac?: string;
}

export interface Settings {
  trustScope: TrustScope;
  /** Read the Wi-Fi network name, which needs Location access in the Mac app */
  wifiNames: boolean;
  signalMinutes: SignalMinutes;
  usageMinutes: UsageMinutes;
  deviceSeconds: DeviceSeconds;
  /** Read how devices are connected from routers that list it, during scans */
  routerDetails: boolean;
  /** Mac app only: show a notification when a scan finds something new */
  notifications: boolean;
  /** Mac app only: keep running in the menu bar when the window is closed */
  menuBar: boolean;
  /** Mac app only: look for a new version each day */
  updateChecks: boolean;
  /** Mac app only: the error log never grows past this */
  logMegabytes: LogMegabytes;
}

export interface UpdateStatus {
  /** The version running now */
  version: string;
  /** A newer version, if there is one */
  latest: string | null;
  checking: boolean;
  /** When a check last worked */
  checkedAt: string | null;
  /** "ready" means it's downloaded, and goes in when the app restarts or quits */
  stage: "downloading" | "ready" | null;
  problem: string | null;
}

export type LocationAccess = "allowed" | "denied" | "not-asked" | "restricted";

export interface WifiNameStatus {
  /** Only the Mac app includes the helper that can read the name */
  available: boolean;
  access: LocationAccess | null;
}

/** What a router showed to prove who it is, for the person to decide on before a password is sent */
export interface RouterCertificate {
  /** SHA-256, as browsers show it */
  fingerprint: string;
  name: string | null;
  issuer: string | null;
  expires: string | null;
  /** An authority this Mac trusts vouches for it. Rare, because most routers make their own */
  verified: boolean;
  /** Against the one trusted before, if a login is saved */
  known: "same" | "changed" | null;
}

/** Everything the dashboard shows for one network */
export interface NetworkView {
  lastScan: ScanResult | null;
  history: ScanHistoryEntry[];
  deepResults: Record<string, DeepScanResult>;
  privilegedResults: Record<string, PrivilegedScanResult>;
  dhcp: DhcpStatus;
}

export const HEALTH_HOURS = [24, 168, 720] as const;
export type HealthHours = (typeof HEALTH_HOURS)[number];

/** This Mac's Wi-Fi signal over a short stretch of time, in dBm */
export interface SignalPoint {
  at: string;
  average: number;
  low: number;
  high: number;
}

export interface SpeedResult {
  downMbps: number;
  upMbps: number;
  /** How long a reply takes, with the connection quiet and with it busy */
  idleMs: number | null;
  busyMs: number | null;
  bytesUsed: number | null;
}

export interface SpeedTest extends SpeedResult {
  at: string;
  signalDbm: number | null;
}

/** How quickly something replies. `ms` is null if it never did */
export interface Delay {
  ms: number | null;
  lostPct: number;
}

export interface Delays {
  /** Null when there's no router to time, such as on some VPNs */
  router: Delay | null;
  internet: Delay;
}

export interface ConnectionCheck {
  at: string;
  quiet: Delays;
  /** The same during a speed test, if it ran with one that finished */
  busy: Delays | null;
  /** Null when not on Wi-Fi */
  signalDbm: number | null;
  /** The line to the internet provider. Null if no router here can say, or it was checked by an older version */
  line: LineCheck | null;
}

/** The Wi-Fi as this Mac found it in one room */
export interface RoomCheck {
  at: string;
  /** What the user calls it */
  room: string;
  /** The average over the check, and the weakest reading in it */
  signalDbm: number;
  lowestDbm: number;
  /** Background noise in dBm. Null if macOS didn't say */
  noiseDbm: number | null;
  band: WifiBand | null;
  quiet: Delays;
  /** Null when speed wasn't tested, or the test didn't finish */
  speed: { downMbps: number; upMbps: number } | null;
}

export type WifiBand = "2.4 GHz" | "5 GHz" | "6 GHz";

/** What a router says about its line to the internet provider */
export interface LineCheck {
  /** Such as "AT&T". Null if the router doesn't say */
  provider: string | null;
  /** The model of the router that said so. It may be a second one, past this network's own */
  router: string;
  /** Null if it couldn't be read */
  up: boolean | null;
  /** Errors that appeared during the check. Null if there was nothing to compare */
  newErrors: number | null;
  /** Each internet port, for a router that lists them */
  ports?: InternetPort[];
}

export interface InternetPort {
  /** What the router calls it, such as "Internet 1" */
  name: string;
  /** "offline" has a cable, but no internet */
  state: "up" | "offline" | "unplugged";
}

/** A router's totals for its internet line, in bytes, since it last started */
export interface UsageReading {
  at: string;
  /** The model that said so. It may be a second one, past this network's own */
  router: string;
  /** Null if it doesn't say */
  startedAt: string | null;
  received: number;
  sent: number;
}

/** Data the whole home used in one stretch of time, in bytes */
export interface UsageBar {
  from: string;
  to: string;
  received: number;
  sent: number;
  /** How much of it was measured. 0 means nothing is known, not that nothing was used */
  minutes: number;
}

export interface UsageHistory {
  router: string;
  latestAt: string;
  /** Where the figures start: the range's start, or the first reading that can be counted from */
  since: string;
  barHours: number;
  /** Oldest first, covering the whole range */
  bars: UsageBar[];
  /** Used between readings too far apart to say when */
  unplaced: { received: number; sent: number } | null;
  /** The router restarted or its totals were cleared, so some use before that was never seen */
  missing: boolean;
}

/** How one network has been working. Kept apart from findings and the score, which are about safety */
export interface NetworkHealth {
  /** Oldest first. A stretch with no readings has no point */
  signal: SignalPoint[];
  /** The length of time each point covers */
  stepMinutes: number;
  latestSignal: { at: string; dbm: number } | null;
  /** Latest first */
  speedTests: SpeedTest[];
  /** Latest first */
  checks: ConnectionCheck[];
  /** Latest first, with a few for each room */
  rooms: RoomCheck[];
  /** Devices whose signal was weak in any of the last few scans that read it, by MAC address */
  weakSignals: Record<string, { weak: number; readings: number }>;
}

export interface AppState {
  scanning: boolean;
  /** The test running from the Health page, if any */
  healthTest: "speed" | "connection" | "room" | null;
  /** The last scan stopped because macOS refused access to the local network */
  networkBlocked: boolean;
  progress: ScanProgress | null;
  lastScan: ScanResult | null;
  history: ScanHistoryEntry[];
  knownDeviceCount: number;
  deepScan: DeepScanStatus | null;
  deepResults: Record<string, DeepScanResult>;
  tools: ToolStatus;
  privilegedRequests: Record<string, PrivilegedRequest>;
  privilegedResults: Record<string, PrivilegedScanResult>;
  dhcp: DhcpStatus;
  networkCheckRequest: PrivilegedRequest | null;
  networks: NetworkSummary[];
  /** The saved network this Mac is on now. Null on a network that hasn't been scanned yet, or none */
  currentNetworkId: string | null;
  connection: ConnectionStatus;
  settings: Settings;
  wifiName: WifiNameStatus;
  /** Whether a router's password can be kept, which needs the Mac app */
  canSaveLogins: boolean;
  /** Set in the Mac app, which can show notifications and stay in the menu bar */
  desktop: {
    notificationProblem: string | null;
    /** Null when it's run from source, which can't update itself */
    update: UpdateStatus | null;
  } | null;
}

// ---------- Deep scan ----------

export interface PingStats {
  sent: number;
  received: number;
  lossPct: number;
  minMs: number | null;
  avgMs: number | null;
  maxMs: number | null;
  jitterMs: number | null;
  ttl: number | null;
  duplicates: number;
}

export interface UdpService {
  port: number;
  service: string;
  detail: string;
}

export interface Insight {
  label: string;
  text: string;
  tone: "good" | "neutral" | "warn" | "bad";
}

export interface DeepScanResult {
  mac: string;
  ip: string;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  ping: PingStats;
  osGuess: string;
  openTcp: OpenPort[];
  udp: UdpService[];
  names: { source: string; name: string }[];
  insights: Insight[];
  findings: Finding[];
  nmap?: NmapResult;
}

export interface DeepScanStatus {
  mac: string;
  progress: ScanProgress;
}

// ---------- External tools ----------

export interface ToolStatus {
  nmap: { installed: boolean; version: string | null; path: string | null };
  brew: boolean;
  checkedAt: string;
}

export interface NmapService {
  port: number;
  name: string | null;
  product: string | null;
  version: string | null;
  extrainfo: string | null;
  ostype: string | null;
  cpe: string | null;
  scripts: { id: string; output: string }[];
}

export interface NmapResult {
  status: "ok" | "missing" | "skipped" | "error";
  version?: string | null;
  note?: string;
  services: NmapService[];
}

// ---------- Privileged scan (user runs nmap with sudo; the app imports the XML) ----------

export interface PrivilegedRequest {
  mac: string;
  ip: string;
  command: string;
  outputPath: string;
  createdAt: string;
}

export interface UdpPort {
  port: number;
  state: "open" | "open|filtered";
  service: string | null;
  product: string | null;
  version: string | null;
  scripts: { id: string; output: string }[];
}

export interface OsMatch {
  name: string;
  accuracy: number;
  family: string | null;
  type: string | null;
}

export interface DhcpServer {
  server: string;
  offeredIp: string | null;
  router: string | null;
  dns: string | null;
}

export interface PrivilegedScanResult {
  mac: string;
  ip: string;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  nmapVersion: string | null;
  command: string;
  os: OsMatch[];
  tcp: OpenPort[];
  udp: UdpPort[];
  /** UDP ports that didn't answer, so nmap can't tell if they're open or filtered */
  udpOpenFiltered: number;
  dhcpServers: DhcpServer[];
  dhcpChecked: boolean;
  findings: Finding[];
}

// ---------- Network-wide DHCP checks ----------

export interface DhcpCheck {
  id: string;
  checkedAt: string;
  /** "device-scan": came along with a device's privileged scan; "network-check": the quick network-only command */
  source: "device-scan" | "network-check";
  sourceMac: string | null;
  gateway: string | null;
  servers: DhcpServer[];
}

export interface DhcpStatus {
  latest: DhcpCheck | null;
  /** Latest check is older than staleAfterDays, so it no longer counts toward findings or the score */
  stale: boolean;
  staleAfterDays: number;
}
