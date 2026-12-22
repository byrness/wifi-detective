import net from "node:net";
import dgram from "node:dgram";
import { Resolver } from "node:dns/promises";
import dnsPacket from "dns-packet";
import { askAgain, checkGently, probe, sweep } from "./tcp.ts";
import { run, mapLimit } from "./util.ts";
import { PORTS } from "./ports.ts";
import { label } from "./analyze.ts";
import { lookupVendor } from "./discovery.ts";
import { nmapServices, applyNmap } from "./nmap.ts";
import { versionFindings } from "./versions.ts";
import { mdnsUnicast, netbios, snmpPublic, ssdpUnicast, guessOs } from "./probes.ts";
import type { DeepScanResult, Device, Finding, Insight, OpenPort, PingStats, ScanProgress, UdpService } from "../../shared/types.ts";

type Report = (p: ScanProgress) => void;

// ---------------------------------------------------------------- ping

async function pingStats(ip: string, count = 20): Promise<PingStats> {
  const out = await run("ping", ["-c", String(count), "-i", "0.25", "-W", "1000", ip], 30_000).catch(() => "");
  const replies = [...out.matchAll(/icmp_seq=(\d+) ttl=(\d+) time=([\d.]+) ms( \(DUP!\))?/g)];
  const unique = replies.filter((r) => !r[4]);
  const times = unique.map((r) => Number(r[3]));
  const avg = times.length ? times.reduce((a, b) => a + b, 0) / times.length : null;
  const jitter = avg !== null && times.length > 1 ? Math.sqrt(times.reduce((s, t) => s + (t - avg) ** 2, 0) / times.length) : null;
  const round = (n: number | null) => (n === null ? null : Math.round(n * 10) / 10);
  return {
    sent: count,
    received: unique.length,
    lossPct: Math.round(((count - unique.length) / count) * 100),
    minMs: round(times.length ? Math.min(...times) : null),
    avgMs: round(avg),
    maxMs: round(times.length ? Math.max(...times) : null),
    jitterMs: round(jitter),
    ttl: unique[0] ? Number(unique[0][2]) : null,
    duplicates: replies.length - unique.length,
  };
}

// ---------------------------------------------------------------- TCP

/** Connect, listen for a greeting, and if the service stays quiet, nudge it with an HTTP request. */
function grabBanner(ip: string, port: number): Promise<string | undefined> {
  return new Promise((resolve) => {
    const sock = new net.Socket();
    let data = Buffer.alloc(0);
    let nudged = false;
    const finish = () => {
      sock.destroy();
      resolve(describeBanner(data));
    };
    sock.setTimeout(1500);
    sock.on("data", (chunk: Buffer) => {
      data = Buffer.concat([data, chunk]);
      if (data.length > 4096) finish();
    });
    sock.on("timeout", () => {
      if (!nudged && data.length === 0) {
        nudged = true;
        sock.write(`GET / HTTP/1.0\r\nHost: ${ip}\r\n\r\n`);
        sock.setTimeout(1500);
      } else finish();
    });
    sock.on("end", finish);
    sock.on("error", finish);
    sock.connect(port, ip);
  });
}

function describeBanner(buf: Buffer): string | undefined {
  if (!buf.length) return undefined;
  const text = buf.toString("latin1");
  if (text.startsWith("HTTP/")) {
    const server = text.match(/^server:\s*(.+)$/im)?.[1]?.trim();
    const title = text.match(/<title[^>]*>([^<]{1,80})<\/title>/i)?.[1]?.trim();
    const status = text.split("\r\n")[0];
    return ["HTTP", status?.replace(/^HTTP\/[\d.]+\s*/, ""), title, server].filter(Boolean).join(" · ");
  }
  if (buf[0] === 0x15 || buf[0] === 0x16) return "TLS service (encrypted)";
  const firstLine = text.split(/\r?\n/)[0]!.replace(/[^\x20-\x7e]/g, "").trim();
  if (/^SSH-/.test(firstLine)) return firstLine;
  if (/^RFB \d/.test(firstLine)) return `VNC (${firstLine})`;
  if (/^220[ -]/.test(firstLine)) return `FTP/SMTP greeting: ${firstLine.slice(4, 100)}`;
  if (buf[0] === 0xff && (buf[1] ?? 0) >= 0xfb) return "Telnet negotiation";
  const printable = firstLine.slice(0, 100);
  return printable.length >= 4 ? printable : `binary protocol (${buf.length} bytes)`;
}

interface TcpResult {
  open: OpenPort[];
  answerRate: number | null;
}

/** Checks the likely ports gently while the device is undisturbed, then sweeps all of them. */
async function tcpScan(ip: string, previouslyOpen: number[], report: Report, from: number, to: number): Promise<TcpResult> {
  const describe = (ports: number[]) =>
    mapLimit(ports, 4, async (port): Promise<OpenPort> => ({ port, service: PORTS[port] ?? guessService(port), banner: await grabBanner(ip, port) }));

  report({ phase: "tcp", percent: from, message: "Checking known and common TCP ports…" });
  const likely = [...previouslyOpen, ...Object.keys(PORTS).map(Number), ...Object.keys(EXTRA_SERVICES).map(Number)];
  const confirmed = await checkGently(likely, (port) => probe(ip, port, 1200));
  const first = await describe(confirmed); // before the sweep, which can leave a small device unresponsive for a while

  const sweepFrom = from + (to - from) * 0.15;
  const { found, answerRate } = await sweep(confirmed, (port) => probe(ip, port, 700), (done, total, extra) => {
    const open = confirmed.length + extra;
    report({
      phase: "tcp",
      percent: Math.round(sweepFrom + ((to - sweepFrom) * done) / total),
      message: `Checking all TCP ports — ${done.toLocaleString()}/${total.toLocaleString()}${open ? ` · ${open} open` : ""}`,
    });
  });
  // Let the device recover before nmap talks to it
  for (let i = 0; i < 5 && confirmed.length && !(await probe(ip, confirmed[0]!, 1200)); i++) await new Promise((r) => setTimeout(r, 1000));
  const unanswered = previouslyOpen.filter((port) => !confirmed.includes(port) && !found.includes(port));
  if (unanswered.length) report({ phase: "tcp", percent: to, message: "Asking again about ports that were open before…" });
  const late = await askAgain(unanswered, confirmed, (port) => probe(ip, port, 2500));
  return { open: [...first, ...(await describe([...found, ...late]))].sort((a, b) => a.port - b.port), answerRate };
}

const EXTRA_SERVICES: Record<number, string> = {
  111: "RPC portmapper (NFS)",
  135: "Windows RPC",
  1080: "SOCKS proxy",
  2049: "NFS file sharing",
  3128: "HTTP proxy",
  5555: "Android debug (ADB)",
  6667: "IRC",
  32400: "Plex Media Server",
  1400: "Sonos control",
  1900: "UPnP",
  3000: "Web app",
  3689: "DAAP (iTunes sharing)",
  5353: "mDNS",
  7000: "AirPlay",
  7100: "AirPlay",
  8009: "Chromecast control",
  8060: "Roku ECP",
  8123: "Home Assistant",
  8883: "MQTT over TLS",
  9000: "Web / admin",
  10001: "Ubiquiti discovery",
  49152: "UPnP device",
  49153: "UPnP device",
};
const guessService = (port: number) => EXTRA_SERVICES[port] ?? (port >= 49152 ? "Dynamic / ephemeral" : "Unknown");

const MODULE_MAKERS = /inpro|ampak|espressif|hon hai|azurewave|universal global|murata|realtek|mediatek|silicon labs|texas instruments|lite-on|liteon|gainspan|qualcomm|broadcom|chongqing|shenzhen|hui zhou|tuya|beken|winner micro/i;

/** What the TCP results mean, without claiming more than the scan could see. */
export function tcpInsights({
  open,
  answerRate,
  previouslyOpen,
  ipv6Only,
  responded,
}: {
  open: OpenPort[];
  answerRate: number | null;
  previouslyOpen: number[];
  /** Ports the network scan reached only over IPv6, which deep scans don't use */
  ipv6Only: number[];
  /** The device answered something else, such as ping, so it's awake */
  responded: boolean;
}): Insight[] {
  const out: Insight[] = [];
  const missing = previouslyOpen.filter((port) => !open.some((p) => p.port === port));
  if (open.length) {
    const high = open.filter((p) => p.port > 1024 && !PORTS[p.port] && !EXTRA_SERVICES[p.port]);
    out.push({
      label: "Listening services",
      text: `${open.length} open TCP port${open.length === 1 ? "" : "s"}${high.length ? `, including ${high.length} uncommon high port(s). Check the banners below for clues` : ""}.`,
      tone: high.length ? "warn" : "neutral",
    });
  } else if (!responded || missing.length) {
    out.push({
      label: "No answer",
      text: "Didn't accept a TCP connection on any port. It may be asleep or gone, so this doesn't show that it's safe. Try again while it's in use.",
      tone: "neutral",
    });
  } else if (ipv6Only.length) {
    out.push({
      label: "Nothing found over IPv4",
      text: "Didn't accept a TCP connection on any port over IPv4.",
      tone: "neutral",
    });
  } else {
    out.push({
      label: "No listening services found",
      text: "Didn't accept a TCP connection on any port. It probably only makes outbound connections (typically to its maker's cloud), which is low-risk.",
      tone: "good",
    });
  }
  const unchecked = ipv6Only.filter((port) => !open.some((p) => p.port === port));
  if (unchecked.length) {
    const one = unchecked.length === 1;
    out.push({
      label: "Open over IPv6",
      text: `Port${one ? "" : "s"} ${unchecked.join(", ")} answered only over IPv6 in the network scan. Deep scans use IPv4, so ${one ? "it wasn't" : "they weren't"} checked over IPv6 here.`,
      tone: "neutral",
    });
  }
  if (missing.length && open.length) {
    out.push({
      label: "Not answering now",
      text: `Port${missing.length === 1 ? "" : "s"} ${missing.join(", ")} ${missing.length === 1 ? "was" : "were"} open in an earlier scan but didn't answer this time. The service may have stopped, or the device may be busy.`,
      tone: "neutral",
    });
  }
  if (answerRate !== null && answerRate < 0.9) {
    out.push({
      label: "Some checks ignored",
      text: `This device answered only ${Math.round(answerRate * 100)}% of repeat checks on ports known to be open, so uncommon ports may be missing. Well-known ports were checked more carefully.`,
      tone: "neutral",
    });
  }
  return out;
}

function interpret(
  d: Device,
  ping: PingStats,
  { open: tcp, answerRate }: TcpResult,
  previouslyOpen: number[],
  udp: UdpService[],
  names: DeepScanResult["names"],
): Insight[] {
  const out: Insight[] = [];
  if (ping.received === 0) {
    out.push({ label: "Ping", text: "Didn't answer ping. It may block ICMP, or it may be asleep or gone.", tone: "neutral" });
  } else if ((ping.jitterMs ?? 0) > 30 && (ping.maxMs ?? 0) > 80) {
    out.push({
      label: "Power saving",
      text: `Response times swing from ${ping.minMs} to ${ping.maxMs} ms. That pattern usually means a low-power Wi-Fi radio that naps between messages, typical of battery or IoT gadgets.`,
      tone: "neutral",
    });
  } else if ((ping.avgMs ?? 99) < 20) {
    out.push({ label: "Responsive", text: `Answers quickly (${ping.avgMs} ms average), like a mains-powered or wired device.`, tone: "neutral" });
  }
  if (ping.duplicates > 0) {
    out.push({
      label: "Duplicate replies",
      text: `${ping.duplicates} duplicate ping replies. Mesh Wi-Fi systems and extenders commonly cause this; it's rarely a concern by itself.`,
      tone: "neutral",
    });
  }

  out.push(...tcpInsights({ open: tcp, answerRate, previouslyOpen, ipv6Only: d.openPorts.filter((p) => p.ipv6 === "only").map((p) => p.port), responded: ping.received > 0 || udp.length > 0 }));

  const generic = /^(linux|localhost|android|unknown|espressif)$/i;
  if (!names.some((n) => !generic.test(n.name)) && !udp.length) {
    out.push({
      label: "Quiet device",
      text: "Doesn't announce a name or any discovery service. Common for appliance Wi-Fi modules (thermostats, sprinkler controllers, garage openers, smart plugs).",
      tone: "neutral",
    });
  }
  if (d.randomizedMac) {
    out.push({
      label: "Private MAC",
      text: "Uses a randomized Wi-Fi address, which almost always means a phone, tablet, watch or laptop with privacy features on.",
      tone: "neutral",
    });
  } else if (d.vendor && MODULE_MAKERS.test(d.vendor)) {
    out.push({
      label: "Wi-Fi module maker",
      text: `${d.vendor} makes Wi-Fi chips that go inside other companies' products, so the brand on the device itself will be different.`,
      tone: "neutral",
    });
  }
  return out;
}

// ---------------------------------------------------------------- main

/** `previouslyOpen`: ports open over IPv4 in earlier scans, which are checked first and most carefully. */
export async function deepScan(d: Device, previouslyOpen: number[], gateway: string | null, report: Report): Promise<DeepScanResult> {
  const started = Date.now();
  const ip = d.ip;

  report({ phase: "ping", percent: 2, message: "Measuring latency and TTL (20 pings)…" });
  const ping = await pingStats(ip);

  report({ phase: "udp", percent: 12, message: "Querying UDP services (mDNS, NetBIOS, SNMP, UPnP)…" });
  const resolver = new Resolver({ timeout: 1500, tries: 1 });
  if (gateway) resolver.setServers([gateway]);
  const [mdns, nb, snmp, ssdp, rdns] = await Promise.all([
    mdnsUnicast(ip),
    netbios(ip),
    snmpPublic(ip),
    ssdpUnicast(ip),
    resolver.reverse(ip).catch(() => [] as string[]),
  ]);

  const udp: UdpService[] = [];
  if (mdns.hostname || mdns.services.length)
    udp.push({ port: 5353, service: "mDNS / Bonjour", detail: [mdns.hostname, ...mdns.services].filter(Boolean).join(", ") });
  if (nb) udp.push({ port: 137, service: "NetBIOS", detail: `Machine name ${nb}` });
  if (snmp) udp.push({ port: 161, service: "SNMP (community “public”)", detail: snmp });
  if (ssdp) udp.push({ port: 1900, service: "UPnP / SSDP", detail: ssdp });

  const names: DeepScanResult["names"] = [];
  for (const n of rdns) names.push({ source: "Router DNS", name: n.replace(/\.$/, "") });
  if (mdns.hostname) names.push({ source: "Bonjour", name: mdns.hostname });
  if (nb) names.push({ source: "NetBIOS", name: nb });

  const tcp = await tcpScan(ip, previouslyOpen, report, 15, 85);
  const rawTcp = tcp.open;

  report({
    phase: "nmap",
    percent: 87,
    message: rawTcp.length ? `Fingerprinting ${rawTcp.length} service(s) with nmap…` : "Checking for nmap…",
  });
  const nmap = await nmapServices(ip, rawTcp.map((p) => p.port));
  const openTcp = applyNmap(rawTcp, nmap.services);

  report({ phase: "analyze", percent: 97, message: "Interpreting results…" });
  const name = label(d);
  const findings: Finding[] = [];
  if (snmp) {
    findings.push({
      id: `snmp-public:${d.mac}`,
      severity: "medium",
      category: "service",
      title: `SNMP answers to the default “public” community on ${name}`,
      detail: `${ip}:161 reveals system details to anyone on the network: ${snmp.slice(0, 120)}`,
      recommendation: "Disable SNMP or change the community string; prefer SNMPv3.",
      deviceMac: d.mac,
      subject: name,
    });
  }
  findings.push(...versionFindings(d.mac, name, ip, openTcp));
  for (const svc of nmap.services) {
    if (svc.scripts.some((x) => x.id === "ftp-anon")) {
      findings.push({
        id: `deep-ftpanon-${d.mac}-${svc.port}`,
        severity: "high",
        category: "service",
        title: `Anonymous FTP login allowed on ${name}, port ${svc.port}`,
        detail: "Anyone on the network can log in without a password and read (possibly write) files.",
        recommendation: "Disable anonymous access in the device's FTP settings, or turn FTP off.",
        deviceMac: d.mac,
      subject: name,
      });
    }
  }
  for (const p of openTcp) {
    if (p.port === 5555) {
      findings.push({
        id: `deep-adb-${d.mac}`,
        severity: "high",
        category: "service",
        title: `Android debug bridge (ADB) is open to the network on ${name}`,
        detail: "Network ADB gives full control of the device without a password and is actively exploited by crypto-mining malware.",
        recommendation: "Turn off USB/wireless debugging in Developer options, or replace cheap Android TV boxes that ship with it enabled.",
        deviceMac: d.mac,
      subject: name,
      });
    }
    if (/telnet/i.test(p.banner ?? "") && p.port !== 23) {
      findings.push({
        id: `deep-telnet-${d.mac}-${p.port}`,
        severity: "high",
        category: "service",
        title: `Telnet running on ${name}, on unusual port ${p.port}`,
        detail: "Hidden Telnet services are a hallmark of insecure IoT firmware and of some backdoors.",
        recommendation: "Update the firmware, isolate the device on a guest network, or replace it.",
        deviceMac: d.mac,
      subject: name,
      });
    }
  }

  return {
    mac: d.mac,
    ip,
    startedAt: new Date(started).toISOString(),
    finishedAt: new Date().toISOString(),
    durationMs: Date.now() - started,
    ping,
    osGuess: guessOs(ping.ttl, openTcp, d.vendor ?? lookupVendor(d.mac), nmap.services.find((x) => x.ostype)?.ostype ?? null),
    openTcp,
    udp,
    names,
    insights: interpret(d, ping, { ...tcp, open: openTcp }, previouslyOpen, udp, names),
    findings,
    nmap,
  };
}
