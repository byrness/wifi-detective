import os from "node:os";
import { randomUUID } from "node:crypto";
import { getNetworkInfo, hostsToScan, localNetwork, requireScannable } from "./network.ts";
import { pingSweep, readArpTable, reverseLookup, lookupVendor, type ArpEntry } from "./discovery.ts";
import { mdnsBrowse, ssdpDiscover } from "../net/multicast.ts";
import { onvifDiscover } from "../net/onvif.ts";
import { scanPorts } from "./ports.ts";
import { requireLocalNetwork } from "./access.ts";
import { netbios, snmpPublic, guessOs } from "./probes.ts";
import { nmapVersionScan, applyNmap } from "./nmap.ts";
import { analyze, arpAnomalies, classifyDevice, deviceRiskScore } from "./analyze.ts";
import { findIpv6, ipv6Status, mergeIpv6Ports, scanIpv6Ports } from "./ipv6.ts";
import { readPortForwards } from "./upnp.ts";
import { readRouterPage } from "./router-page.ts";
import { isRandomizedMac, mapLimit } from "./util.ts";
import { readWifiName } from "./wifi-name.ts";
import { readRouter, type LoginSource } from "../routers/index.ts";
import { routerLogins } from "../router-logins.ts";
import { findQuiet, readLastReplies } from "./quiet.ts";
import { estimateLinks } from "./replies.ts";
import { routerName, store, type KnownDevice, type NetworkIdentity } from "../store.ts";
import type { Stayed } from "../store/on-network.ts";
import type { Device, OpenPort, NewScan, ScanProgress } from "../../shared/types.ts";

/** The password saved for the router this Mac is connected to now, if there is one. */
function savedLogin(): LoginSource | undefined {
  const id = store.connection === "known" ? store.currentNetworkId : null;
  return id ? { open: () => routerLogins.open(id), stop: (problem) => routerLogins.stop(id, problem) } : undefined;
}

/**
 * Scans the network this Mac is on, and saves the result. `stayed` throws if the Mac has since left it. Devices left
 * behind look gone and their ports closed, so a scan that's cut short like that isn't saved.
 */
export async function runScan(progress: (p: ScanProgress) => void, stayed: () => Promise<Stayed>): Promise<NewScan> {
  const started = Date.now();
  const report = (phase: string, percent: number, message: string) => progress({ phase, percent: Math.round(percent), message });

  report("network", 2, "Reading network configuration…");
  requireScannable(await localNetwork()); // first, so nothing is sent through a VPN
  const net = await getNetworkInfo();
  requireScannable(net);
  // Only with the user's say-so: reading the name needs Location access
  if (store.settings.wifiNames && net.wifi?.connected) net.wifi.ssid = (await readWifiName()) ?? net.wifi.ssid;

  // Without permission the scan would find nothing wrong because it couldn't look, so check before and after the sweep
  const waiting = () => report("access", 3, "Waiting for you to allow local network access…");
  const neighbors = (entries: ArpEntry[]) => entries.map((e) => e.ip).filter((ip) => ip !== net.ip && ip !== net.gateway);
  await requireLocalNetwork(neighbors(await readArpTable(net.interface)), waiting);

  // Slow, so it runs alongside everything else. It never fails the scan
  const routerDetails = store.settings.routerDetails && net.gateway ? readRouter(net.gateway, { logins: savedLogin() }) : null;

  // Passive discovery first: Bonjour, UPnP and ONVIF replies are easy to miss while the sweep saturates the network
  report("discover", 4, "Listening for Bonjour, UPnP and camera announcements…");
  const [mdns, ssdp, onvif] = await Promise.all([mdnsBrowse(5000), ssdpDiscover(4000), onvifDiscover(4000)]);

  const routerUpnp = net.gateway ? ssdp.get(net.gateway) : undefined;
  if (routerUpnp) {
    report("forwards", 11, "Asking the router which ports it opens to the internet…");
    net.portForwards = await readPortForwards(net.gateway!, [...routerUpnp.locations]);
  }

  const hosts = hostsToScan(net);
  const ttls = await pingSweep(hosts, (done) =>
    report("sweep", 12 + (done / hosts.length) * 28, `Probing ${net.cidr} — ${done}/${hosts.length} addresses`),
  );

  report("arp", 41, "Reading ARP table…");
  let arp = await readArpTable(net.interface);

  // Re-probe anything that announced itself but didn't make it into the ARP cache (sleepy devices)
  const inArp = new Set(arp.map((e) => e.ip));
  const hostSet = new Set(hosts);
  const missing = [...new Set([...mdns.keys(), ...ssdp.keys(), ...onvif.keys()])].filter((ip) => hostSet.has(ip) && !inArp.has(ip) && ip !== net.ip);
  if (missing.length) {
    report("arp", 42, `Re-probing ${missing.length} quiet device(s)…`);
    const extra = await pingSweep([...missing, ...missing], () => {});
    for (const [ip, ttl] of extra) ttls.set(ip, ttl);
    arp = await readArpTable(net.interface);
  }

  const others = neighbors(arp);
  if (!others.some((ip) => ttls.has(ip) || mdns.has(ip) || ssdp.has(ip) || onvif.has(ip))) await requireLocalNetwork(others, waiting, 0);

  // Merge ARP entries into a device list keyed by MAC (first IP wins; duplicates are flagged separately)
  const byMac = new Map<string, string>();
  for (const e of arp) if (!byMac.has(e.mac)) byMac.set(e.mac, e.ip);
  if (net.mac) byMac.set(net.mac, net.ip);

  net.ipv6 = ipv6Status(net.interface);
  const neighbors6 = net.ipv6.enabled ? await findIpv6(net.interface) : null;
  // A device with no IPv4 address is listed by its IPv6 one, but only if it answered: macOS remembers old ones for a day
  for (const mac of neighbors6?.answered ?? []) if (!byMac.has(mac) && mac !== net.mac) byMac.set(mac, neighbors6!.addresses.get(mac)![0]!);

  const ips = [...byMac.values()].filter((ip) => !ip.includes(":"));
  const targetIps = ips.filter((ip) => ip !== net.ip);

  // Names and one-packet UDP checks: router DNS, NetBIOS machine names, SNMP with the default community
  report("names", 44, `Resolving names and probing UDP services on ${byMac.size} devices…`);
  const nb = new Map<string, string>();
  const snmp = new Map<string, string>();
  const [rdns] = await Promise.all([
    reverseLookup(ips, net.gateway),
    mapLimit(targetIps, 32, async (ip) => {
      const [n, s] = await Promise.all([netbios(ip), snmpPublic(ip)]);
      if (n) nb.set(ip, n);
      if (s) snmp.set(ip, s);
    }),
  ]);

  let openPorts: Map<string, OpenPort[]> = await scanPorts(targetIps, store.settings.deviceSeconds, (done, total) =>
    report("ports", 50 + (done / total) * 22, `Checking common services — ${done}/${total} probes`),
  );

  // Runs alongside the remaining checks. It never fails the scan
  const routerPage = net.gateway ? readRouterPage(net.gateway, openPorts.get(net.gateway) ?? []) : null;

  // Services can be open over IPv6 alone, where an IPv4 scan never sees them
  const targets6 = new Map([...(neighbors6?.addresses ?? [])].filter(([mac]) => mac !== net.mac && byMac.has(mac)));
  const openPorts6 = await scanIpv6Ports(targets6, net.interface, (done, total) =>
    report("ports", 72 + (done / total) * 8, `Checking common services over IPv6 — ${done}/${total} probes`),
  );

  // The ARP table still lists devices that have just left, so make sure of any that nothing has been heard from
  const usuallyReply = store.answerPings();
  const suspects = [...byMac]
    .map(([mac, ip]) => ({ mac, ips: [...new Set([ip, ...arp.filter((e) => e.mac === mac).map((e) => e.ip)])], answersPings: usuallyReply.has(mac) }))
    .filter(
      ({ mac, ips }) =>
        mac !== net.mac &&
        !neighbors6?.answered.has(mac) &&
        !openPorts6.get(mac)?.length &&
        !ips.some((ip) => ip === net.gateway || ttls.has(ip) || mdns.has(ip) || ssdp.has(ip) || onvif.has(ip) || nb.has(ip) || snmp.has(ip) || openPorts.get(ip)?.length),
    );
  if (suspects.length) report("quiet", 80, `Checking again for ${suspects.length} quiet device(s)…`);
  const pingAgain = async (ips: string[]) => {
    const extra = await pingSweep(ips, () => {});
    for (const [ip, ttl] of extra) ttls.set(ip, ttl);
    return extra;
  };
  const quiet = await findQuiet(suspects, started, pingAgain, () => readLastReplies(net.interface));

  // nmap (optional): identify exact software versions on the ports we found open
  const targets = new Map([...openPorts].map(([ip, ports]) => [ip, ports.map((p) => p.port)]));
  const withPorts = [...targets.values()].filter((p) => p.length).length;
  report("nmap", 81, withPorts ? `Identifying software on ${withPorts} device(s) with nmap…` : "Checking for nmap…");
  const nmap = await nmapVersionScan(targets, (done, total) =>
    report("nmap", 81 + (done / total) * 14, `Identifying software with nmap — ${done}/${total} devices`),
  );
  const nmapOs = new Map<string, string>();
  if (nmap) {
    openPorts = new Map([...openPorts].map(([ip, ports]) => [ip, applyNmap(ports, nmap.get(ip) ?? [])]));
    for (const [ip, svcs] of nmap) {
      const os = svcs.find((s) => s.ostype)?.ostype;
      if (os) nmapOs.set(ip, os);
    }
  }

  let details: Awaited<typeof routerDetails> = null;
  if (routerDetails) {
    report("router", 95, "Checking how devices are connected…");
    details = await routerDetails;
    // After the port checks, which would slow the replies down
    if (details?.estimate) {
      report("router", 95, "Timing replies from each device…");
      const byIp = await estimateLinks(targetIps, net.gateway!);
      details.links = byIp && new Map([...byMac].flatMap(([mac, ip]) => (byIp.has(ip) ? [[mac, byIp.get(ip)!] as const] : [])));
      details.readAt = new Date().toISOString();
    }
    if (details) net.routerDetails = { model: details.model, readAt: details.links && details.readAt, estimated: details.estimate, note: details.note };
  }

  net.routerPage = await routerPage;

  report("analyze", 96, "Analyzing risks…");
  const still = await stayed(); // nothing after this waits, so it can't move before the result is saved
  const now = new Date().toISOString();
  // The router and address range tell networks apart, so new devices and changes are judged against this network only
  const routerMac = [...byMac].find(([, ip]) => ip === net.gateway)?.[0] ?? null;
  const wifiName = store.settings.wifiNames ? (net.wifi?.ssid ?? null) : null;
  const identity: NetworkIdentity = { routerMac, cidr: net.cidr, wifiName, routerName: null };
  const known: Record<string, KnownDevice> = store.knownOn(identity);
  const hasPriorScan = store.hasPriorScanOn(identity);

  const devices: Device[] = [...byMac].map(([mac, ip]) => {
    const k = known[mac];
    const m = mdns.get(ip);
    const s = ssdp.get(ip);
    const isSelf = mac === net.mac;
    const vendor = lookupVendor(mac);
    const ports = mergeIpv6Ports(openPorts.get(ip) ?? [], openPorts6.get(mac) ?? []);
    const ttl = isSelf ? null : (ttls.get(ip) ?? null);
    const lastSeen = quiet.has(mac) && k?.seenHere ? k.lastSeen : now;
    const base = {
      mac,
      ip,
      ipv6: neighbors6?.addresses.get(mac) ?? [],
      hostname:
        (isSelf ? os.hostname().replace(/\.local$/, "") : null) ??
        m?.hostname?.replace(/\.local$/, "") ??
        rdns.get(ip) ??
        nb.get(ip) ??
        k?.hostname ??
        null,
      vendor,
      randomizedMac: isRandomizedMac(mac),
      isGateway: ip === net.gateway,
      isSelf,
      openPorts: ports,
      upnp: s
        ? {
            friendlyName: s.friendlyName ?? k?.upnpName ?? undefined,
            manufacturer: s.manufacturer,
            model: s.model,
            server: s.server,
            igd: [...s.st].some((st) => /InternetGatewayDevice|WANIPConnection/.test(st)),
          }
        : k?.upnpName
          ? { friendlyName: k.upnpName }
          : undefined,
      onvif: onvif.get(ip),
      mdnsServices: [...(m?.services ?? [])].sort(),
      link: details?.links?.get(mac),
      ttl,
      osGuess: isSelf ? `${os.type() === "Darwin" ? "macOS" : os.type()} (this computer)` : ttl || ports.length ? guessOs(ttl, ports, vendor, nmapOs.get(ip) ?? null) : null,
      netbiosName: nb.get(ip) ?? null,
      snmp: snmp.get(ip) ?? null,
      firstSeen: k?.seenHere ? k.firstSeen : now,
      lastSeen,
      mayBeOffline: quiet.has(mac),
      trusted: k?.trusted ?? isSelf,
      nickname: k?.nickname ?? null,
      note: k?.note ?? null,
      isNew: !k?.seenHere || k.review === "needed",
    };
    known[mac] = {
      mac,
      firstSeen: k?.firstSeen ?? now,
      lastSeen,
      lastIp: ip,
      trusted: base.trusted,
      nickname: base.nickname,
      hostname: base.hostname,
      upnpName: base.upnp?.friendlyName ?? null,
    };
    const autoKind = classifyDevice(base);
    return { ...base, kind: k?.kind ?? autoKind, autoKind, riskScore: 0 };
  });

  const { findings, score } = analyze(arpAnomalies(arp, net.gateway, net.mac), net, devices, hasPriorScan);
  for (const d of devices) d.riskScore = deviceRiskScore(d.mac, findings);

  const router = devices.find((d) => d.isGateway);
  identity.routerName = router ? routerName({ nickname: router.nickname, upnpName: router.upnp?.friendlyName, hostname: router.hostname, vendor: router.vendor }) : null;

  const result: NewScan = {
    id: randomUUID(),
    networkId: "", // set when it's saved
    startedAt: new Date(started).toISOString(),
    finishedAt: new Date().toISOString(),
    durationMs: Date.now() - started,
    network: net,
    devices,
    findings,
    resolvedFindings: [],
    nmapUsed: !!nmap,
    score,
  };
  store.recordScan(still, result, known, identity);
  report("done", 100, `Found ${devices.length} devices and ${findings.length} findings`);
  return result;
}
