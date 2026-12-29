import { KIND_LABEL, SEVERITY_LABEL } from "../shared/labels.ts";
import type { Device, Finding, NetworkSummary, NetworkView, ScanResult } from "../shared/types.ts";
import { nameInText } from "../shared/names.ts";

const esc = (v: unknown) => String(v ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const when = (iso: string) => new Date(iso).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" });
const words = (s: string) => new RegExp(`(?<![\\p{L}\\p{N}])${s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "giu");

const REMOVED = "[address removed]";
/** Last line of defense: anything that looks like an address, wherever it came from */
const scrub = (s: string) =>
  s
    .replace(/\b(?:[0-9a-f]{2}[:-]){5}[0-9a-f]{2}\b/gi, REMOVED)
    .replace(/(?<![\w:])(?:[0-9a-f]{0,4}:){2,7}[0-9a-f]{0,4}(?:%\w+)?(?![\w:])/gi, REMOVED)
    .replace(/\b\d{1,3}(?:\.\d{1,3}){3}(?:\/\d+)?\b/g, REMOVED);

/** How a report refers to things: by their real names, or by stand-ins that don't identify anyone. */
interface Names {
  device: (d: Device) => string;
  title: (f: Finding) => string;
  detail: (f: Finding) => string;
}

const REAL: Names = { device: nameInText, title: (f) => f.title, detail: (f) => f.detail };

function standIns(scan: ScanResult, network: NetworkSummary): Names {
  const alias = new Map<string, string>();
  const counts: Record<string, number> = {};
  const all = [...scan.devices, ...scan.offlineDevices];
  for (const d of all) {
    const kind = d.isSelf ? "This computer" : d.isGateway ? "Router" : d.kind === "unknown" ? "Unknown device" : KIND_LABEL[d.kind];
    counts[kind] = (counts[kind] ?? 0) + 1;
    alias.set(d.mac, d.isSelf || d.isGateway ? kind : `${kind} ${counts[kind]}`);
  }
  // Every name a finding might mention, longest first so that part of a longer name isn't left behind
  const known = new Map<string, string>();
  for (const n of [network.name, network.routerName, scan.network.wifi?.ssid, ...network.wifiNames]) if (n) known.set(n, "[network]");
  for (const d of all) for (const n of [d.nickname, d.hostname, d.upnp?.friendlyName, d.netbiosName]) if (n && n.length > 1) known.set(n, alias.get(d.mac)!);
  const ordered = [...known].sort(([a], [b]) => b.length - a.length);
  const hide = (text: string, f: Finding) => {
    let s = text;
    const own = (f.deviceMac && alias.get(f.deviceMac)) || "a device";
    if (f.subject) s = s.replace(words(f.subject), () => own);
    for (const [name, to] of ordered) s = s.replace(words(name), () => to);
    return scrub(s);
  };
  return {
    device: (d) => alias.get(d.mac)!,
    // Findings saved by older versions don't say which name they used, so keep only the part before it
    title: (f) => hide(f.subject || !f.deviceMac ? f.title : f.title.split(/ on (?=\S)| at |: /)[0]!, f),
    // What a device says about itself over SNMP can hold its name, place and owner
    detail: (f) => hide(f.id.startsWith("snmp-public:") ? f.detail.replace(/(to anyone on the network).*/s, "$1.") : f.detail, f),
  };
}

const table = (head: string[], rows: string[][]) =>
  `<table><thead><tr>${head.map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join("")}</tr>`).join("")}</tbody></table>`;

/**
 * A web page that stands on its own, to print or send to someone. The private version is built from chosen facts,
 * rather than by deleting from the full one: names become stand-ins like "Printer 1", and addresses, notes and
 * whatever devices say about themselves are left out.
 */
export function buildReport(view: NetworkView, network: NetworkSummary, hideNames: boolean, now = new Date()): string | null {
  const scan = view.lastScan;
  if (!scan) return null;
  const names = hideNames ? standIns(scan, network) : REAL;
  const net = scan.network;

  const finding = (f: Finding) =>
    `<li><p class="sev ${f.severity}">${esc(SEVERITY_LABEL[f.severity])}${f.accepted ? " · accepted" : ""}</p><h3>${esc(names.title(f))}</h3><p>${esc(names.detail(f))}</p><p><b>What to do:</b> ${esc(f.recommendation)}</p>${
      f.accepted?.note && !hideNames ? `<p><b>Why it was accepted:</b> ${esc(f.accepted.note)}</p>` : ""
    }</li>`;

  const ports = (d: Device) =>
    d.openPorts.map((p) => `${p.port} ${p.service}${p.product ? ` (${[p.product, p.version].filter(Boolean).join(" ")})` : ""}`).join(", ") || "None found";
  const deviceRows = [...scan.devices, ...scan.offlineDevices].map((d) => [
    names.device(d),
    KIND_LABEL[d.kind],
    ...(hideNames ? [] : [d.ip, d.mac, d.vendor ?? "", d.note ?? ""]),
    d.isSelf ? "Not checked" : ports(d),
    d.offline ? `Not answering, last seen ${when(d.lastSeen)}` : d.mayBeOffline ? `May be offline, last seen ${when(d.lastSeen)}` : d.trusted ? "Trusted" : "Not trusted",
  ]);

  const unsure = scan.devices.filter((d) => d.mayBeOffline).length;
  const deviceAt = (ip: string) => scan.devices.find((d) => d.ip === ip);
  const forwards = net.portForwards?.filter((p) => p.enabled);
  const facts: [string, string][] = [
    ["Wi-Fi security", net.wifi?.connected ? (net.wifi.security ?? "macOS didn't say") : "Not on Wi-Fi"],
    ["Wi-Fi signal", net.wifi?.signalDbm != null ? `${net.wifi.signalDbm} dBm` : "Unknown"],
    ["IPv6", !net.ipv6 ? "Not checked" : net.ipv6.enabled ? "In use" : "Not in use"],
    ["DHCP servers", !view.dhcp.latest || view.dhcp.stale ? "Not checked recently" : String(view.dhcp.latest.servers.length)],
    ...(hideNames
      ? []
      : ([
          ["Address range", net.cidr],
          ["Router", net.gateway ?? "Unknown"],
          ["DNS servers", net.dnsServers.join(", ") || "Unknown"],
          ["Public IP address", net.publicIp ?? "Unknown"],
        ] as [string, string][])),
  ];
  const heading = hideNames ? "Home network report" : `Network report: ${network.name}`;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>${esc(heading)}</title>
<style>
body{font:15px/1.55 -apple-system,system-ui,sans-serif;color:#1e293b;max-width:60rem;margin:2.5rem auto;padding:0 1.25rem}
h1{font-size:1.7rem;margin:0}h2{font-size:1.2rem;margin:2.5rem 0 .75rem}h3{font-size:1rem;margin:.1rem 0}p{margin:.3rem 0}
.meta{color:#64748b}.score{font-size:1.15rem;margin-top:1rem}ul{list-style:none;padding:0}li{border-top:1px solid #e2e8f0;padding:.9rem 0;break-inside:avoid}
.sev{font-size:.85rem;font-weight:600}.critical{color:#b91c1c}.high{color:#c2410c}.medium{color:#b45309}.low{color:#0369a1}.info{color:#64748b}
.scroll{overflow-x:auto}table{border-collapse:collapse;width:100%;font-size:.88rem}th,td{text-align:left;vertical-align:top;padding:.45rem .8rem .45rem 0;border-top:1px solid #e2e8f0}th{color:#64748b;font-weight:500;border:0}
@media print{body{margin:0;max-width:none}.scroll{overflow:visible}}
</style>
</head>
<body>
<h1>${esc(heading)}</h1>
<p class="meta">Scanned ${esc(when(scan.finishedAt))}. Report made ${esc(when(now.toISOString()))} by Wi-Fi Detective.${hideNames ? " Names and addresses have been left out." : " This describes a home network in detail, so share it with care."}</p>
<p class="score"><b>Security score: ${scan.score} out of 100.</b> ${scan.devices.length - unsure} devices answered${unsure ? `, and ${unsure} more may be offline` : ""}.</p>
<h2>Findings</h2>
${scan.findings.length ? `<ul>${scan.findings.map(finding).join("")}</ul>` : "<p>No risky services or suspicious devices found.</p>"}
${scan.acceptedFindings.length ? `<h2>Accepted findings</h2><p>The owner chose to live with these. They don't count toward the score.</p><ul>${scan.acceptedFindings.map(finding).join("")}</ul>` : ""}
<h2>Network</h2>
<div class="scroll">${table(["What", "Result"], facts)}</div>
<h2>Open to the internet</h2>
${
  forwards === undefined
    ? "<p>The router didn't give a list of the ports it opens, so this wasn't checked.</p>"
    : forwards.length
      ? `<div class="scroll">${table(
          ["Port", "Goes to", "Its port", ...(hideNames ? [] : ["Asked for by"])],
          forwards.map((p) => {
            const d = deviceAt(p.ip);
            return [`${p.protocol} ${p.externalPort}`, d ? names.device(d) : hideNames ? "A device that wasn't found" : p.ip, String(p.internalPort), ...(hideNames ? [] : [p.description])];
          }),
        )}</div>`
      : "<p>The router lists no open ports.</p>"
}
<h2>Devices</h2>
<div class="scroll">${table(["Device", "Type", ...(hideNames ? [] : ["Address", "MAC address", "Manufacturer", "Note"]), "Open ports", "Status"], deviceRows)}</div>
</body>
</html>
`;
}
