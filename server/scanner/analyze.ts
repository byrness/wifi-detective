import type { Device, DeviceKind, Finding, NetworkInfo, PortForward, Severity } from "../../shared/types.ts";
import { isPublicIpv6 } from "./ipv6.ts";
import { versionFindings } from "./versions.ts";

const has = (s: string | null | undefined, re: RegExp) => !!s && re.test(s);

/**
 * Makers of cameras, and names cameras give themselves. Short names can't have a letter on either side: "ring" is
 * also in "Manufacturing". Tapo is on plugs and bulbs too, so only its camera and doorbell models count.
 */
const CAMERA = new RegExp(
  [
    "hikvision|dahua|reolink|amcrest|wyze|eufy|lorex|foscam|vivotek|mobotix|uniview|hanwha vision|wisenet|zmodo|night owl|ezviz|tiandy|avigilon|verkada",
    "axis communications|_axis-video",
    "(?<![a-z])(arlo|swann|annke|imou|pelco|ring(?! access)|blink(?! services))(?![a-z])", // Ring Access and Blink Services are other companies
    "(?<![a-z])tapo[ _-]*t?[cd]\\d",
    "camera|ipcam|doorbell",
  ].join("|"),
  "i",
);

/**
 * What web pages and server software say on cameras and video recorders. Computers and storage run camera apps too, so
 * this leaves out plain "camera", which only counts when nothing else says what the device is.
 */
const CAMERA_PAGE =
  /(?<![a-z])(?:ip|network|web|wi-?fi|internet)[ _-]?camera|ipcam|netsurveillance|hipcam|dnvrs-webs|(?<![a-z])(?:dvr|nvr)(?![a-z])|hikvision|dahua|reolink|amcrest|foscam|vivotek|mobotix|uniview/i;

/**
 * Matches names with no letter before them, except an owner or a room that runs into them, as in "alexsdell" or
 * "kitchenecho". "jonas" isn't a "nas", because "jo" is neither.
 */
const start = (names: string) => `(?<![a-z])(?:my|the|home|family|office|kitchen|garage|basement|[a-z]*room|[a-z]+s)?(?:${names})`;
/** The same, with no letter after them either: "intel" is also in "Intelligent". */
const alone = (names: string) => `${start(names)}(?![a-z])`;
const anyOf = (...parts: string[]) => new RegExp(parts.join("|"), "i");

/**
 * Names for the other types. Ordinary words and syllables go in `alone`, along with the longer words devices are really
 * called, such as "EchoDot" or "mynas". A brand that models run on from, such as "SonosFive", goes in `start` instead,
 * leaving out the few other companies that begin the same way: a model missing from a list would go unrecognized.
 */
const PHONE_HOST = anyOf("iphone|ipad|android|galaxy", "(?<!mega)pixel(?:xl|pro|fold|watch|tablet)?(?![a-z])", "watch(?![a-z])");
const ROUTER = anyOf(
  "eero|meraki|ubiquiti|netgear|linksys|extender",
  start("unifi(?!ed|cat)|arris|orbi(?!t|c|wise|s(?!atellite))"), // Not "Unified" or "Orbit"
  alone("(?:tp-?link)?deco(?:[a-z]{1,2}(?=\\d))?|(?:wifi)?mesh(?:router|node|point|ap|wifi)?"),
);
const PRINTER = anyOf(
  "_ipp|_printer|_pdl-datastream|printer|hewlett|lexmark|xerox",
  start("epson|canon(?!ical)|brother(?!s|hood)"), // Often run on into a model or serial number
);
const NAS = anyOf(
  "synology|diskstation|qnap|truenas|freenas|western digital|_smb.*_afpovertcp",
  // QNAP's own names are "NAS" and six characters of the address
  alone("(?:media|plex|file|storage|backup|open|ready|t|wd|ugreen|buffalo|asustor|zyxel)?nas(?:box|server|drive|backup|storage|[0-9a-f]{6})?"),
);
const TV = anyOf(
  "roku|samsung|_display|lg electronics|vizio(?!n)|hisense|_googlecast|chromecast|_airplay.*appletv|apple ?tv|fire ?tv|_androidtvremote",
  alone("tcl(?:smart|google|android)?(?:tv)?"),
);
const SPEAKER = anyOf(
  "_raop|amazon technologies|google home|nest audio|homepod",
  start("sonos(?!ite|cape|ound|ystem)|bose(?!r)"),
  alone("(?:amazon)?echo(?:dot|show|studio|plus|pop|spot|flex|input|auto|sub|link|glow)?"),
);
const CONSOLE = anyOf("nintendo|sony interactive|playstation|\\bps[45]\\b|(?<!le)xbox", alone("valve(?:index)?"));
const IOT = anyOf(
  "espressif|roomba|tuya|shelly|tp-link.*kasa|lifx|philips lighting|signify|ecobee|nest labs|broadlink|sonoff|_hap\\b|_matter|wemo|belkin|govee|_hue",
  start("irobot|tapo|m?ihome"),
);
const PHONE = anyOf("android|galaxy|oneplus|xiaomi|_companion-link", start("iphone|ipad"), alone("pixel(?:xl|pro|fold|watch|tablet)?"));
const COMPUTER = anyOf(
  "macbook|mac mini|\\bmac\\b|_workstation|raspberry|-pi\\b|laptop|_ssh|_sftp|_rfb|_smb|lenovo|asustek|microsoft",
  start("desktop|apple|dell(?!king|a(?![a-z])|['’][a-z])"), // Not the Italian "della" or "dell'Idea"
  alone("imac|intel(?:nuc)?"),
);

export function classifyDevice(d: Omit<Device, "kind" | "riskScore">): DeviceKind {
  if (d.isGateway) return "router";
  if (d.isSelf) return "computer";
  const host = d.hostname ?? "";
  if (/macbook|imac(?:pro)?(?![a-z])|mac-?mini|mac-?studio|\bmac\b|windows|desktop|laptop/i.test(host)) return "computer";
  if (PHONE_HOST.test(host)) return "phone";
  if (has([d.vendor, d.hostname].join(" "), ROUTER)) return "router";
  const v = d.vendor ?? "";
  const text = [v, d.hostname, d.upnp?.friendlyName, d.upnp?.model, d.upnp?.manufacturer, ...d.mdnsServices]
    .filter(Boolean)
    .join(" ");
  const ports = new Set(d.openPorts.map((p) => p.port));
  const pages = d.openPorts.flatMap((p) => [p.banner, p.product]).filter(Boolean).join(" ");

  if (has(text, /nordic ?track|\bifit\b|\bpeloton\b|technogym|life fitness|wahoo fitness|concept2|\bprecor\b|\btonal\b|\bhydrow\b|withings|fitbit|resmed|omron healthcare|oura health|polar electro/i))
    return "fitness";
  if (d.onvif?.video || has([text, d.onvif?.name, d.onvif?.model].join(" "), CAMERA) || ports.has(37777))
    return "camera";
  if (has(text, PRINTER) || ports.has(9100))
    return "printer";
  if (has(text, NAS) || has(text, /[a-z]NAS(?![A-Za-z])/)) return "nas"; // Capitals set it apart in "AlexNAS"
  if (has(text, TV))
    return "tv";
  if (has(text, SPEAKER)) return "speaker";
  if (has(text, CONSOLE)) return "console";
  if (has(pages, CAMERA_PAGE)) return "camera"; // Before the maker's name, which is often only the Wi-Fi chip's
  if (has(text, IOT))
    return "iot";
  if (ports.has(62078) || has(text, PHONE)) return "phone";
  if (ports.has(445) || ports.has(22) || ports.has(3389) || has(text, COMPUTER))
    return "computer";
  // Other things stream video this way too, so it only counts when nothing else says what this is
  if ([554, 8554, 34567].some((port) => ports.has(port)) || has(text, /_rtsp\b/i) || has(pages, CAMERA)) return "camera";
  if (d.randomizedMac) return "phone";
  return "unknown";
}

/** Findings get stable ids (e.g. "port:<mac>:23") so scans can be compared: new, ongoing, resolved. */
export const f = (
  id: string,
  severity: Severity,
  category: Finding["category"],
  title: string,
  detail: string,
  recommendation: string,
  deviceMac?: string,
  extra: Pick<Finding, "basis" | "subject"> = {},
): Finding => ({ id, severity, category, title, detail, recommendation, deviceMac, ...extra });

export const label = (d: Pick<Device, "nickname" | "hostname" | "upnp" | "vendor" | "ip">) => d.nickname ?? d.hostname ?? d.upnp?.friendlyName ?? d.vendor ?? d.ip;

interface PortRule {
  severity: Severity;
  title: string;
  why: string;
  fix: string;
}

const PORT_RULES: Record<number, PortRule> = {
  23: {
    severity: "high",
    title: "Telnet is open",
    why: "Telnet sends passwords in plain text and is a favorite target of IoT botnets like Mirai.",
    fix: "Disable Telnet in the device's settings, update its firmware, or replace the device.",
  },
  2375: {
    severity: "high",
    title: "Unauthenticated Docker API exposed",
    why: "Anyone on the network can run containers with root access on this host.",
    fix: "Bind the Docker daemon to a Unix socket only, or protect it with TLS.",
  },
  21: {
    severity: "medium",
    title: "FTP server running",
    why: "FTP transmits credentials and files unencrypted.",
    fix: "Turn off FTP or switch to SFTP.",
  },
  7547: {
    severity: "medium",
    title: "TR-069 remote management port open",
    why: "ISP remote-management services have had serious remote-takeover bugs.",
    fix: "Make sure router firmware is current; ask your ISP if it can be disabled.",
  },
  3389: {
    severity: "medium",
    title: "Remote Desktop (RDP) is reachable",
    why: "RDP is heavily targeted for brute-force and exploits.",
    fix: "Disable it if unused, or require Network Level Authentication and a strong password.",
  },
  5900: {
    severity: "medium",
    title: "VNC screen sharing is reachable",
    why: "VNC often uses weak passwords and may allow full control of the machine.",
    fix: "Disable Screen Sharing if not needed, or restrict it to specific users.",
  },
  6379: {
    severity: "medium",
    title: "Redis database exposed",
    why: "Redis has no authentication by default.",
    fix: "Bind Redis to localhost or enable requirepass/ACLs.",
  },
  27017: {
    severity: "medium",
    title: "MongoDB exposed",
    why: "Unauthenticated MongoDB instances are routinely wiped or ransomed.",
    fix: "Bind to localhost or enable authentication.",
  },
  9200: {
    severity: "medium",
    title: "Elasticsearch exposed",
    why: "Elasticsearch may expose all indexed data without authentication.",
    fix: "Enable security features or bind to localhost.",
  },
  1883: {
    severity: "low",
    title: "Unencrypted MQTT broker",
    why: "MQTT on 1883 is plain-text and frequently has no authentication, letting others control smart-home devices.",
    fix: "Require authentication and use TLS (port 8883).",
  },
  3306: {
    severity: "low",
    title: "MySQL reachable on the network",
    why: "Databases should rarely be exposed to every device on the LAN.",
    fix: "Bind to localhost unless other machines need access.",
  },
  5432: {
    severity: "low",
    title: "PostgreSQL reachable on the network",
    why: "Databases should rarely be exposed to every device on the LAN.",
    fix: "Bind to localhost unless other machines need access.",
  },
  554: {
    severity: "low",
    title: "Video stream (RTSP) available",
    why: "Camera streams are sometimes viewable without a password.",
    fix: "Make sure the camera requires a strong password and has current firmware.",
  },
  8554: {
    severity: "low",
    title: "Video stream (RTSP) available",
    why: "Camera streams are sometimes viewable without a password.",
    fix: "Make sure the camera requires a strong password and has current firmware.",
  },
  34567: {
    severity: "medium",
    title: "Video recorder service exposed",
    why: "Many low-cost cameras and recorders use this port, and their software has a history of serious security holes.",
    fix: "Update its firmware, set a strong password and put it on an isolated network.",
  },
  37777: {
    severity: "medium",
    title: "Dahua DVR service exposed",
    why: "This DVR protocol has a long history of authentication-bypass vulnerabilities.",
    fix: "Update firmware and put the DVR on an isolated network.",
  },
};

/** Services that should never be reachable from the internet, on top of the ones that are risky anywhere */
const NOT_FOR_INTERNET = new Set([139, 445, 548, 515, 631, 9100, ...Object.keys(PORT_RULES).map(Number)]);

/** One finding for each device the router opens to the internet, rather than one for every port. */
function forwardFindings(net: NetworkInfo, devices: Device[]): Finding[] {
  const byIp = new Map<string, PortForward[]>();
  for (const p of net.portForwards ?? []) if (p.enabled) byIp.set(p.ip, [...(byIp.get(p.ip) ?? []), p]);
  return [...byIp].map(([ip, forwards]) => {
    const d = devices.find((x) => x.ip === ip);
    const name = d ? label(d) : ip;
    const risky = forwards.filter((p) => p.protocol === "TCP" && NOT_FOR_INTERNET.has(p.internalPort));
    const list = forwards.map((p) => `${p.protocol} ${p.externalPort}${p.internalPort === p.externalPort ? "" : ` (to its port ${p.internalPort})`}`);
    const shown = list.length > 8 ? `${list.slice(0, 8).join(", ")} and ${list.length - 8} more` : list.join(", ");
    // Games and calls ask for a different UDP port each time, so only TCP ports count as a change
    const tcp = [...new Set(forwards.filter((p) => p.protocol === "TCP").map((p) => p.internalPort))].sort((a, b) => a - b);
    return f(
      `upnp-forward:${d?.mac ?? ip}`,
      risky.length ? "high" : "low",
      "network",
      `Router opens ${list.length === 1 ? "a port" : `${list.length} ports`} to the internet for ${name}`,
      `The router forwards ${shown} to ${ip}.` +
        (risky.length
          ? ` Port ${risky.map((p) => p.internalPort).join(", ")} is for use inside a home network, and attackers search the internet for it.`
          : " Games, calls and file sharing often ask for this, but anything can."),
      risky.length
        ? "Remove this forward in your router's settings now, unless you set it up on purpose. A VPN is a safer way to connect from outside."
        : "If you don't know why this device needs it, remove the forward in your router's settings.",
      d?.mac,
      { basis: tcp.join(","), subject: name },
    );
  });
}

const SEVERITY_WEIGHT: Record<Severity, number> = { critical: 30, high: 15, medium: 7, low: 2, info: 0 };

export function analyze(
  extra: Finding[],
  net: NetworkInfo, devices: Device[], hasPriorScan: boolean): { findings: Finding[]; score: number } {
  const findings: Finding[] = [...extra];

  // --- Wi-Fi ---
  const sec = net.wifi?.security ?? "";
  if (net.wifi?.connected) {
    if (!sec) {
      findings.push(
        f("wifi:unknown", "info", "wifi", "Couldn't check your Wi-Fi's security", "macOS didn't say how this Wi-Fi network is protected.", "Check in System Settings > Wi-Fi, or scan again."),
      );
    } else if (/^(none|open)$/i.test(sec)) {
      findings.push(
        f("wifi:open", "critical", "wifi", "Wi-Fi network has no password", "Anyone nearby can join and see unencrypted traffic.", "Enable WPA3 or WPA2 (AES) in your router settings."),
      );
    } else if (/WEP/i.test(sec)) {
      findings.push(f("wifi:wep", "critical", "wifi", "Wi-Fi uses WEP", "WEP can be cracked in minutes.", "Switch to WPA3 or WPA2 (AES)."));
    } else if (/^WPA( Personal| Enterprise)?$|TKIP/i.test(sec)) {
      findings.push(f("wifi:wpa1", "high", "wifi", "Wi-Fi uses outdated WPA/TKIP", `Security mode: ${sec}.`, "Switch to WPA2 (AES) or WPA3."));
    } else if (/WPA2/i.test(sec) && !/WPA3/i.test(sec)) {
      findings.push(
        f("wifi:wpa2", "info", "wifi", "Wi-Fi uses WPA2", "WPA2 is still solid with a long, random passphrase.", "If all your devices support it, consider WPA3 or WPA2/WPA3 mixed mode."),
      );
    }
    const openNearby = net.wifi.nearbyNetworks.filter((n) => /^(none|open)$|WEP/i.test(n.security ?? ""));
    if (openNearby.length) {
      findings.push(
        f("wifi:open-nearby", "info", "wifi", `${openNearby.length} open/WEP network(s) nearby`, "Your devices could auto-join untrusted open networks with familiar names.", "Remove unused open networks from your devices' saved Wi-Fi lists."),
      );
    }
  }

  // --- Network level ---
  if (net.gateway && net.dnsServers.length) {
    const privateRe = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/;
    const odd = net.dnsServers.filter((s) => privateRe.test(s) && s !== net.gateway);
    if (odd.length) {
      findings.push(
        f("network:dns-local", "low", "network", "DNS points to a non-router local address", `DNS servers: ${odd.join(", ")}. This is normal if you run Pi-hole/AdGuard; otherwise it could mean a rogue DHCP server.`, "Confirm you recognise this DNS server.", undefined, { basis: [...odd].sort().join(",") }),
      );
    }
  }

  findings.push(...forwardFindings(net, devices));

  // --- Per device ---
  for (const d of devices) {
    if (d.isSelf) continue;
    const name = label(d);

    for (const p of d.openPorts) {
      const rule = PORT_RULES[p.port];
      if (rule) findings.push(f(`port:${d.mac}:${p.port}`, rule.severity, "service", `${rule.title} on ${name}`, `${d.ip}:${p.port} — ${rule.why}${overIpv6(d, p)}`, rule.fix, d.mac, { subject: name }));
    }

    findings.push(...versionFindings(d.mac, name, d.ip, d.openPorts));

    if (d.snmp) {
      findings.push(
        f(
          `snmp-public:${d.mac}`,
          "medium",
          "service",
          `SNMP answers to the default “public” community on ${name}`,
          `${d.ip}:161 reveals system details to anyone on the network: ${d.snmp.slice(0, 120)}`,
          "Disable SNMP or change the community string; prefer SNMPv3.",
          d.mac,
          { subject: name },
        ),
      );
    }

    if (d.isGateway) {
      const web = d.openPorts.map((p) => p.port);
      if (web.includes(80) && !web.includes(443)) {
        findings.push(
          f(`router-http:${d.mac}`, "low", "service", "Router admin page uses plain HTTP", "Your router's login page isn't encrypted, so the admin password could be sniffed on the LAN.", "Enable HTTPS admin if available and use a strong admin password.", d.mac),
        );
      }
      if (d.upnp?.igd) {
        const open = net.portForwards?.filter((p) => p.enabled).length;
        const now =
          open === undefined
            ? net.portForwards === null
              ? " The router didn't share its list of open ports."
              : ""
            : open
              ? ` It lists ${open} open now. The Network page shows them.`
              : " It lists none open now.";
        findings.push(
          f(`upnp-igd:${d.mac}`, "medium", "network", "UPnP port forwarding is enabled on the router", `Any device (including malware) can open ports on your router to the internet without asking.${now}`, "Disable UPnP in router settings unless a game console or app requires it.", d.mac),
        );
      }
    }

    if (d.isNew && hasPriorScan && !d.trusted) {
      findings.push(newDeviceFinding(d, false));
    } else if (!d.trusted && !d.vendor && !d.randomizedMac && !d.hostname) {
      findings.push(
        f(`device-unidentified:${d.mac}`, "low", "device", `Unidentified device at ${d.ip}`, `MAC ${d.mac} has no registered manufacturer and no hostname.`, "Find it in your router's client list; mark it trusted once identified.", d.mac),
      );
    }

    if (d.kind === "camera" && !d.trusted) {
      findings.push(
        f(`device-camera:${d.mac}`, "info", "device", `Camera detected: ${name}`, "Cameras are high-value targets and often run outdated firmware.", "Keep it updated and consider putting IoT devices on a guest network.", d.mac, { subject: name }),
      );
    }
  }

  const score = scoreFindings(findings);
  const order: Severity[] = ["critical", "high", "medium", "low", "info"];
  findings.sort((a, b) => order.indexOf(a.severity) - order.indexOf(b.severity));
  return { findings, score };
}

function overIpv6(d: Device, p: Device["openPorts"][number]): string {
  if (!p.ipv6) return "";
  const where = p.ipv6 === "only" ? " It answers only over IPv6." : " It also answers over IPv6.";
  return d.ipv6?.some(isPublicIpv6) ? `${where} This device has a public IPv6 address, so only the router's firewall keeps it off the internet.` : where;
}

/** A device that joined after the network's first scan. Kept until you trust or review it, even if it has left. */
export const newDeviceFinding = (d: Pick<Device, "mac" | "ip" | "firstSeen" | "nickname" | "hostname" | "upnp" | "vendor">, gone: boolean): Finding => {
  const name = label(d);
  return f(
    `device-new:${d.mac}`,
    "medium",
    "device",
    `New device joined: ${name}`,
    `${d.ip} (${d.mac}) wasn't seen in earlier scans.${gone ? " It didn't answer the latest scan, so it may have left." : ""}`,
    "If you don't recognise it, change your Wi-Fi password and check your router's client list. If you do, trust it or mark it as reviewed.",
    d.mac,
    { subject: name },
  );
};

/** ARP-level anomaly check: one MAC answering for several IPs (possible ARP spoofing / MITM). */
export function arpAnomalies(
  arp: { ip: string; mac: string }[],
  gateway: string | null,
  selfMac: string | null,
): Finding[] {
  const ipsByMac = new Map<string, string[]>();
  for (const e of arp) ipsByMac.set(e.mac, [...(ipsByMac.get(e.mac) ?? []), e.ip]);
  const out: Finding[] = [];
  for (const [mac, ips] of ipsByMac) {
    if (ips.length < 2 || mac === selfMac) continue;
    const gw = gateway && ips.includes(gateway);
    out.push(
      f(
        `arp:${mac}`,
        gw ? "high" : "low",
        "network",
        gw ? "Router's MAC address is claimed by another IP" : `One device answers for ${ips.length} IP addresses`,
        `${mac} → ${ips.join(", ")}. ${gw ? "This is a classic sign of ARP spoofing (a man-in-the-middle attack), though mesh systems and range extenders can also cause it." : "Often harmless (range extenders, VMs, stale cache) but can indicate ARP spoofing."}`,
        gw ? "Identify the device behind these IPs. If it isn't your mesh/extender, disconnect it and change your Wi-Fi password." : "Re-scan; if it persists, identify the device.",
        mac,
        { basis: [...ips].sort().join(",") },
      ),
    );
  }
  return out;
}

export function deviceRiskScore(mac: string, findings: Finding[]): number {
  return findings.filter((x) => x.deviceMac === mac).reduce((s, x) => s + SEVERITY_WEIGHT[x.severity], 0);
}

export function scoreFindings(findings: Finding[]): number {
  const penalty = findings.reduce((s, x) => s + SEVERITY_WEIGHT[x.severity], 0);
  return Math.max(0, Math.min(100, 100 - penalty));
}
