import dgram from "node:dgram";
import dnsPacket from "dns-packet";
import type { OpenPort } from "../../shared/types.ts";

/** Single-packet UDP probes and OS heuristics, shared by the regular scan and deep scan. */

// ---------------------------------------------------------------- UDP

export function udpQuery(ip: string, port: number, payload: Buffer, timeoutMs = 2000): Promise<Buffer | null> {
  return new Promise((resolve) => {
    const sock = dgram.createSocket("udp4");
    const timer = setTimeout(() => {
      sock.close();
      resolve(null);
    }, timeoutMs);
    sock.on("message", (msg, rinfo) => {
      if (rinfo.address !== ip) return;
      clearTimeout(timer);
      sock.close();
      resolve(msg);
    });
    sock.on("error", () => {
      clearTimeout(timer);
      sock.close();
      resolve(null);
    });
    sock.send(payload, port, ip);
  });
}

export async function mdnsUnicast(ip: string): Promise<{ hostname?: string; services: string[] }> {
  const reverse = ip.split(".").reverse().join(".") + ".in-addr.arpa";
  const ask = (name: string, type: "PTR") =>
    udpQuery(ip, 5353, dnsPacket.encode({ type: "query", id: Math.floor(Math.random() * 65535), questions: [{ name, type }] }), 1500);
  const [rev, svc] = await Promise.all([ask(reverse, "PTR"), ask("_services._dns-sd._udp.local", "PTR")]);
  const parse = (b: Buffer | null) => {
    try {
      return b ? dnsPacket.decode(b) : null;
    } catch {
      return null;
    }
  };
  const ptrs = (b: Buffer | null) =>
    (parse(b)?.answers ?? []).flatMap((a) => (a.type === "PTR" ? [String(a.data).replace(/\.local$/, "")] : []));
  return { hostname: ptrs(rev)[0], services: ptrs(svc) };
}

/** NetBIOS node-status query: Windows PCs, Samba servers and some NAS boxes answer with their machine name. */
export async function netbios(ip: string): Promise<string | undefined> {
  const name = Buffer.from("CKAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA");
  const pkt = Buffer.concat([
    Buffer.from([0x13, 0x37, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x20]),
    name,
    Buffer.from([0x00, 0x00, 0x21, 0x00, 0x01]),
  ]);
  const res = await udpQuery(ip, 137, pkt);
  if (!res || res.length < 57) return undefined;
  const count = res[56]!;
  for (let i = 0; i < count; i++) {
    const off = 57 + i * 18;
    if (off + 18 > res.length) break;
    const n = res.subarray(off, off + 15).toString("latin1").trim();
    const suffix = res[off + 15];
    const group = (res[off + 16]! & 0x80) !== 0;
    if (suffix === 0x00 && !group && n) return n;
  }
  return undefined;
}

/** SNMP v1 GET sysDescr.0 with the default "public" community. */
export async function snmpPublic(ip: string): Promise<string | undefined> {
  const pkt = Buffer.from(
    "302902010004067075626c6963a01c0204" + "13371337" + "020100020100300e300c06082b060102010101000500",
    "hex",
  );
  const res = await udpQuery(ip, 161, pkt);
  if (!res) return undefined;
  // Find the sysDescr OID (1.3.6.1.2.1.1.1.0) and decode the OCTET STRING value that follows it
  const oid = Buffer.from("06082b06010201010100", "hex");
  const at = res.indexOf(oid);
  if (at < 0) return "responds (no description)";
  let i = at + oid.length;
  if (res[i] !== 0x04) return "responds (no description)";
  i++;
  let len = res[i++]!;
  if (len & 0x80) {
    // long-form BER length
    const bytes = len & 0x7f;
    len = 0;
    for (let b = 0; b < bytes; b++) len = (len << 8) | res[i++]!;
  }
  const text = res.subarray(i, i + len).toString("latin1").replace(/[^\x20-\x7e]+/g, " ").trim();
  return text || "responds (no description)";
}

export async function ssdpUnicast(ip: string): Promise<string | undefined> {
  const msg = Buffer.from(`M-SEARCH * HTTP/1.1\r\nHOST: ${ip}:1900\r\nMAN: "ssdp:discover"\r\nMX: 1\r\nST: ssdp:all\r\n\r\n`);
  const res = await udpQuery(ip, 1900, msg);
  if (!res) return undefined;
  const text = res.toString();
  return text.match(/^server:\s*(.+)$/im)?.[1]?.trim() ?? "responds";
}


export function guessOs(ttl: number | null, tcp: OpenPort[], vendor: string | null, nmapOs: string | null): string {
  if (nmapOs && /ubuntu|debian|raspbian|windows|freebsd|ios|mac os/i.test(nmapOs)) return `${nmapOs} (nmap)`;
  const banners = tcp.map((p) => p.banner ?? "").join(" ");
  const ports = new Set(tcp.map((p) => p.port));
  if (/ubuntu/i.test(banners)) return "Linux (Ubuntu)";
  if (/debian|raspbian/i.test(banners)) return "Linux (Debian / Raspberry Pi OS)";
  if (ports.has(62078)) return "Apple iOS / iPadOS / watchOS";
  if (ports.has(3389) || (ports.has(445) && ttl !== null && ttl > 64)) return "Windows";
  if (nmapOs) return `${nmapOs} (nmap)`;
  if (ttl === null) return "Unknown (no ping reply)";
  if (ttl > 128) return "Network equipment or embedded RTOS (TTL 255)";
  if (ttl > 64) return "Windows (TTL 128)";
  if (/apple/i.test(vendor ?? "")) return "Apple (macOS / iOS family)";
  return "Linux / Unix-like — includes Android, macOS and most smart-home gadgets (TTL 64)";
}

