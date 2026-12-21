import net from "node:net";
import dgram from "node:dgram";
import { Resolver } from "node:dns/promises";
import dnsPacket from "dns-packet";
import { run, mapLimit } from "./util.ts";
import { PORTS } from "./ports.ts";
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

function probe(ip: string, port: number, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const sock = new net.Socket();
    const done = (open: boolean) => {
      sock.destroy();
      resolve(open);
    };
    sock.setTimeout(timeoutMs);
    sock.once("connect", () => done(true));
    sock.once("timeout", () => done(false));
    sock.once("error", () => done(false));
    sock.connect(port, ip);
  });
}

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

async function fullTcpScan(ip: string, report: Report, from: number, to: number): Promise<OpenPort[]> {
  const total = 65535;
  const open: number[] = [];
  let next = 1;
  let done = 0;
  let lastReport = 0;
  await Promise.all(
    Array.from({ length: 500 }, async () => {
      while (next <= total) {
        const port = next++;
        if (await probe(ip, port, 700)) open.push(port);
        done++;
        if (done - lastReport >= 1000 || done === total) {
          lastReport = done;
          report({
            phase: "tcp",
            percent: Math.round(from + ((to - from) * done) / total),
            message: `Checking all TCP ports — ${done.toLocaleString()}/${total.toLocaleString()}${open.length ? ` · ${open.length} open` : ""}`,
          });
        }
      }
    }),
  );
  open.sort((a, b) => a - b);
  return mapLimit(open, 8, async (port) => ({ port, service: PORTS[port] ?? guessService(port), banner: await grabBanner(ip, port) }));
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

function interpret(d: Device, ping: PingStats, tcp: OpenPort[], udp: UdpService[], names: DeepScanResult["names"]): Insight[] {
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

  if (tcp.length === 0) {
    out.push({
      label: "No listening services",
      text: "Accepts no connections on any of the 65,535 TCP ports. It only makes outbound connections (typically to its maker's cloud), which is low-risk.",
      tone: "good",
    });
  } else {
    const high = tcp.filter((p) => p.port > 1024 && !PORTS[p.port] && !EXTRA_SERVICES[p.port]);
    out.push({
      label: "Listening services",
      text: `${tcp.length} open TCP port${tcp.length === 1 ? "" : "s"}${high.length ? `, including ${high.length} uncommon high port(s). Check the banners below for clues` : ""}.`,
      tone: high.length ? "warn" : "neutral",
    });
  }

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

export async function deepScan(d: Device, gateway: string | null, report: Report): Promise<DeepScanResult> {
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

  const rawTcp = await fullTcpScan(ip, report, 15, 85);

  report({
    phase: "nmap",
    percent: 87,
    message: rawTcp.length ? `Fingerprinting ${rawTcp.length} service(s) with nmap…` : "Checking for nmap…",
  });
  const nmap = await nmapServices(ip, rawTcp.map((p) => p.port));
  const openTcp = applyNmap(rawTcp, nmap.services);

  report({ phase: "analyze", percent: 97, message: "Interpreting results…" });
  const findings: Finding[] = [];
  if (snmp) {
    findings.push({
      id: `snmp-public:${d.mac}`,
      severity: "medium",
      category: "service",
      title: "SNMP answers to the default “public” community",
      detail: `${ip}:161 reveals system details to anyone on the network: ${snmp.slice(0, 120)}`,
      recommendation: "Disable SNMP or change the community string; prefer SNMPv3.",
      deviceMac: d.mac,
    });
  }
  findings.push(...versionFindings(d.mac, d.nickname ?? d.hostname ?? ip, ip, openTcp));
  for (const svc of nmap.services) {
    if (svc.scripts.some((x) => x.id === "ftp-anon")) {
      findings.push({
        id: `deep-ftpanon-${d.mac}-${svc.port}`,
        severity: "high",
        category: "service",
        title: `Anonymous FTP login allowed on port ${svc.port}`,
        detail: "Anyone on the network can log in without a password and read (possibly write) files.",
        recommendation: "Disable anonymous access in the device's FTP settings, or turn FTP off.",
        deviceMac: d.mac,
      });
    }
  }
  for (const p of openTcp) {
    if (p.port === 5555) {
      findings.push({
        id: `deep-adb-${d.mac}`,
        severity: "high",
        category: "service",
        title: "Android debug bridge (ADB) is open to the network",
        detail: "Network ADB gives full control of the device without a password and is actively exploited by crypto-mining malware.",
        recommendation: "Turn off USB/wireless debugging in Developer options, or replace cheap Android TV boxes that ship with it enabled.",
        deviceMac: d.mac,
      });
    }
    if (/telnet/i.test(p.banner ?? "") && p.port !== 23) {
      findings.push({
        id: `deep-telnet-${d.mac}-${p.port}`,
        severity: "high",
        category: "service",
        title: `Telnet running on non-standard port ${p.port}`,
        detail: "Hidden Telnet services are a hallmark of insecure IoT firmware and of some backdoors.",
        recommendation: "Update the firmware, isolate the device on a guest network, or replace it.",
        deviceMac: d.mac,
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
    insights: interpret(d, ping, openTcp, udp, names),
    findings,
    nmap,
  };
}
