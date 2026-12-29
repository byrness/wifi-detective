import fs from "node:fs";
import path from "node:path";
import { dataDir, privateFolder } from "../db.ts";
import { attr } from "./nmap.ts";
import { PORTS } from "./ports.ts";
import { versionFindings } from "./versions.ts";
import type { DhcpCheck, DhcpServer, Finding, OpenPort, OsMatch, PrivilegedScanResult, UdpPort } from "../../shared/types.ts";
import type { ConfirmedAddress } from "./confirmed-address.ts";

/**
 * Privileged scans never run inside the app. The app builds an nmap command, the user runs it with sudo in
 * their own Terminal, and the app imports the XML file it writes. Root access stays with the user.
 */

const privDir = () => path.join(dataDir(), "privileged");

const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
const IFACE = /^[a-z]+\d+$/;
const shellQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
export const macToFile = (mac: string) => mac.replace(/:/g, "-");

export function buildCommand(opts: { nmapPath: string; ip: ConfirmedAddress; mac: string; iface: string }): { command: string; outputPath: string } {
  if (!IPV4.test(opts.ip)) throw new Error("Invalid IP address");
  if (!IFACE.test(opts.iface)) throw new Error("Invalid interface name");
  privateFolder(privDir());
  const outputPath = path.join(privDir(), `${macToFile(opts.mac)}.xml`);
  const args = [
    "-sS", // SYN scan of TCP
    "-sU", // UDP scan
    "--top-ports 100", // the 100 most common ports of each protocol
    "-O --osscan-guess", // OS fingerprinting
    "-sV --version-light",
    "-Pn -n",
    `-e ${opts.iface}`,
    "-T4 --max-retries 2 --host-timeout 25m",
    // Broadcast DHCP discover finds every DHCP server on the network (it only asks; it never takes an address)
    `--script ${shellQuote("broadcast-dhcp-discover or (default and safe)")}`,
    `-oX ${shellQuote(outputPath)}`,
    opts.ip,
  ];
  return { command: `sudo ${shellQuote(opts.nmapPath)} ${args.join(" ")}`, outputPath };
}

/** Key used for the network-wide DHCP check in the requests table and its result file name. */
export const NETWORK_CHECK_KEY = "network";

/**
 * Quick network-only check: no target, so nmap runs just the broadcast DHCP script (~10 seconds).
 * It needs root because the script listens on the DHCP client port.
 */
export function buildNetworkCheckCommand(opts: { nmapPath: string; iface: string }): { command: string; outputPath: string } {
  if (!IFACE.test(opts.iface)) throw new Error("Invalid interface name");
  privateFolder(privDir());
  const outputPath = path.join(privDir(), `${NETWORK_CHECK_KEY}.xml`);
  const command = `sudo ${shellQuote(opts.nmapPath)} --script broadcast-dhcp-discover -e ${opts.iface} -oX ${shellQuote(outputPath)}`;
  return { command, outputPath };
}

// ------------------------------------------------------------------ parsing

const scriptsIn = (body: string) =>
  [...body.matchAll(/<script\b[^>]*>/g)].map((s) => ({ id: attr(s[0], "id") ?? "", output: (attr(s[0], "output") ?? "").trim() }));

export function parseDhcp(xml: string): { checked: boolean; servers: DhcpServer[] } {
  const pre = xml.match(/<prescript>([\s\S]*?)<\/prescript>/)?.[1] ?? "";
  const script = [...pre.matchAll(/<script\b[^>]*>/g)].find((s) => attr(s[0], "id") === "broadcast-dhcp-discover");
  if (!script) return { checked: false, servers: [] };
  const output = attr(script[0], "output") ?? "";
  const servers: DhcpServer[] = [];
  for (const block of output.split(/Response \d+ of \d+:/).slice(1)) {
    const field = (name: string) => block.match(new RegExp(`${name}:\\s*(\\S+)`))?.[1] ?? null;
    const server = field("Server Identifier");
    if (server && !servers.some((s) => s.server === server)) {
      servers.push({ server, offeredIp: field("IP Offered"), router: field("Router"), dns: field("Domain Name Server") });
    }
  }
  return { checked: true, servers };
}

/** When nmap finished, from the run's closing stats (falls back to now). */
export function finishedAt(xml: string): string {
  const t = Number(attr(xml.match(/<finished\b[^>]*>/)?.[0] ?? "", "time") ?? 0) * 1000;
  return new Date(t || Date.now()).toISOString();
}

/** Whether a command's run began before a time, so it can't be the command made then. nmap only gives whole seconds. */
export function startedBefore(xml: string, at: string): boolean {
  const start = Number(attr(xml.match(/<nmaprun\b[^>]*>/)?.[0] ?? "", "start") ?? 0);
  return start < Math.floor(Date.parse(at) / 1000);
}

/** False if the device that answered isn't the one meant, because its address has since gone to another. nmap can't always tell. */
export function isFrom(xml: string, mac: string): boolean {
  const seen = [...xml.matchAll(/<address\b[^>]*>/g)].find((a) => attr(a[0], "addrtype") === "mac");
  return !seen || attr(seen[0], "addr")?.toLowerCase() === mac;
}

export function parsePrivilegedXml(xml: string, mac: string, ip: string, command: string): Omit<PrivilegedScanResult, "findings"> {
  const run = xml.match(/<nmaprun\b[^>]*>/)?.[0] ?? "";
  const finished = xml.match(/<finished\b[^>]*>/)?.[0] ?? "";
  const start = Number(attr(run, "start") ?? 0) * 1000;
  const end = Number(attr(finished, "time") ?? 0) * 1000;
  const host = xml.match(/<host\b[\s\S]*?<\/host>/)?.[0] ?? "";

  const tcp: OpenPort[] = [];
  const udp: UdpPort[] = [];
  let udpOpenFiltered = 0;
  for (const m of host.matchAll(/<port protocol="(tcp|udp)" portid="(\d+)">([\s\S]*?)<\/port>/g)) {
    const [, proto, portStr, body] = m as unknown as [string, string, string, string];
    const port = Number(portStr);
    const state = attr(body.match(/<state\b[^>]*>/)?.[0] ?? "", "state");
    const svc = body.match(/<service\b[^>]*>/)?.[0] ?? "";
    if (proto === "tcp" && state === "open") {
      tcp.push({
        port,
        service: attr(svc, "name") ?? PORTS[port] ?? "Unknown",
        product: attr(svc, "product"),
        version: attr(svc, "version"),
        extrainfo: attr(svc, "extrainfo"),
        cpe: body.match(/<cpe>([^<]+)<\/cpe>/)?.[1] ?? null,
        source: "nmap",
      });
    } else if (proto === "udp" && state === "open") {
      udp.push({ port, state: "open", service: attr(svc, "name"), product: attr(svc, "product"), version: attr(svc, "version"), scripts: scriptsIn(body) });
    } else if (proto === "udp" && state === "open|filtered") {
      udpOpenFiltered++;
    }
  }
  // nmap collapses many ports into <extraports state="open|filtered" count="N">
  for (const e of host.matchAll(/<extraports state="open\|filtered" count="(\d+)"/g)) udpOpenFiltered += Number(e[1]);

  const os: OsMatch[] = [...host.matchAll(/<osmatch\b[^>]*>([\s\S]*?)<\/osmatch>/g)].slice(0, 3).map((m) => {
    const cls = m[1]!.match(/<osclass\b[^>]*>/)?.[0] ?? "";
    return {
      name: attr(m[0], "name") ?? "Unknown",
      accuracy: Number(attr(m[0], "accuracy") ?? 0),
      family: attr(cls, "osfamily"),
      type: attr(cls, "type"),
    };
  });

  const dhcp = parseDhcp(xml);
  return {
    mac,
    ip,
    startedAt: new Date(start || Date.now()).toISOString(),
    finishedAt: new Date(end || Date.now()).toISOString(),
    durationMs: Math.max(0, end - start),
    nmapVersion: attr(run, "version"),
    command,
    os,
    tcp: tcp.sort((a, b) => a.port - b.port),
    udp: udp.sort((a, b) => a.port - b.port),
    udpOpenFiltered,
    dhcpServers: dhcp.servers,
    dhcpChecked: dhcp.checked,
  };
}

// ------------------------------------------------------------------ findings

const UDP_RULES: Record<number, { severity: Finding["severity"]; title: string; why: string; fix: string }> = {
  69: {
    severity: "medium",
    title: "TFTP server running",
    why: "TFTP has no authentication; anyone on the network can download (and often upload) files. IoT devices sometimes leave it on after setup.",
    fix: "Disable TFTP on the device or update its firmware.",
  },
  5683: {
    severity: "low",
    title: "CoAP smart-home protocol exposed",
    why: "CoAP often has no authentication, so other devices on the network may be able to control this one.",
    fix: "Check the device's settings for access control, and consider an isolated IoT network.",
  },
  1900: {
    severity: "info",
    title: "Answers UPnP discovery",
    why: "UPnP lets the device advertise itself and, on routers, accept port-forwarding requests.",
    fix: "Disable UPnP if you don't use it.",
  },
  623: {
    severity: "high",
    title: "IPMI management interface",
    why: "IPMI gives low-level control of a computer and has well-known authentication weaknesses.",
    fix: "Disable IPMI or restrict it to a separate management network.",
  },
};

/** Rogue DHCP findings for one network-wide check (shown on the dashboard, not on a device). */
export function dhcpFindings(check: DhcpCheck): Finding[] {
  return check.servers
    .filter((s) => s.server !== check.gateway)
    .map((s) => ({
      id: `dhcp-rogue:${s.server}`,
      severity: "high" as const,
      category: "network" as const,
      title: `Unexpected DHCP server at ${s.server}`,
      detail: `A device other than your router (${check.gateway ?? "unknown"}) is handing out network settings${s.router ? `, pointing devices at router ${s.router}` : ""}${s.dns ? ` and DNS ${s.dns}` : ""}. This is how many man-in-the-middle attacks work, though mesh systems and extenders in router mode can also do it.`,
      recommendation: "Identify the device at this address. If it isn't your mesh or a second router you set up, disconnect it and change your Wi-Fi password.",
    }));
}

/** Device-specific findings only; the DHCP result is recorded separately as a network-wide check. */
export function privilegedFindings(r: Omit<PrivilegedScanResult, "findings">, name: string): Finding[] {
  const out: Finding[] = [];
  for (const u of r.udp) {
    const rule = UDP_RULES[u.port];
    if (!rule) continue;
    out.push({
      id: `udp:${r.mac}:${u.port}`,
      severity: rule.severity,
      category: "service",
      title: `${rule.title} on ${name}`,
      detail: `${r.ip}:${u.port}/udp — ${rule.why}`,
      recommendation: rule.fix,
      deviceMac: r.mac,
      subject: name,
    });
  }
  out.push(...versionFindings(r.mac, name, r.ip, r.tcp));
  return out;
}

// ------------------------------------------------------------------ watching for result files

/** A file is complete once nmap writes the closing tag. */
function completeXml(file: string): string | null {
  try {
    const xml = fs.readFileSync(file, "utf8");
    return /<\/nmaprun>\s*$/.test(xml) ? xml : null;
  } catch {
    return null;
  }
}

export function pendingResultFiles(macs: string[]): { mac: string; xml: string; file: string }[] {
  const out: { mac: string; xml: string; file: string }[] = [];
  for (const mac of macs) {
    const file = path.join(privDir(), `${macToFile(mac)}.xml`);
    const xml = completeXml(file);
    if (xml) out.push({ mac, xml, file });
  }
  return out;
}

/** Once imported, everything the app uses is in the database. Works even though sudo made root the file's owner: only the folder's permissions matter. */
export const deleteResultFile = (file: string) => fs.rmSync(file, { force: true });

/**
 * Deletes every result file, apart from those of commands still waiting. Older versions kept each one they imported, and
 * those don't say which network they're from.
 */
export function deleteResultFiles(waiting: string[]) {
  if (!fs.existsSync(privDir())) return;
  const keep = new Set(waiting.map((file) => path.basename(file)));
  for (const name of fs.readdirSync(privDir())) if (!keep.has(name)) fs.rmSync(path.join(privDir(), name), { recursive: true, force: true });
}
