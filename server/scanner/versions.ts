import type { Finding, OpenPort, Severity } from "../../shared/types.ts";

/**
 * Offline, version-based checks against well-known vulnerabilities. Nothing leaves the machine.
 *
 * Deliberately small and conservative: only widely documented issues with clear version boundaries.
 * Linux distributions often backport fixes without changing the upstream version, so findings say
 * "may be affected" whenever the version string carries a distribution tag.
 */

interface VersionRule {
  id: string;
  product: RegExp;
  /** Affected when this returns true for the parsed version */
  affected: (v: number[], raw: string) => boolean;
  severity: Severity;
  /** Instead, for a Linux distribution's own build, which may already have the fix */
  distroSeverity?: Severity;
  title: string;
  detail: string;
  recommendation: string;
}

/** "10.0p2" -> [10, 0, 2]; "2.4.49" -> [2, 4, 49]; "2016.74" -> [2016, 74] */
export function parseVersion(v: string): number[] {
  return (v.match(/\d+/g) ?? []).slice(0, 4).map(Number);
}

/** Negative if a < b, 0 if equal, positive if a > b (missing parts count as 0). */
export function cmp(a: number[], b: number[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

const lt = (v: number[], b: string) => cmp(v, parseVersion(b)) < 0;
const gte = (v: number[], b: string) => cmp(v, parseVersion(b)) >= 0;
const eq = (v: number[], b: string) => cmp(v, parseVersion(b)) === 0;

const RULES: VersionRule[] = [
  {
    id: "vsftpd-backdoor",
    product: /^vsftpd$/i,
    affected: (_v, raw) => /^2\.3\.4\b/.test(raw),
    severity: "critical",
    title: "vsftpd 2.3.4 (backdoored release)",
    detail: "This exact release was distributed with a backdoor that opens a root shell (CVE-2011-2523).",
    recommendation: "Replace it immediately with a current vsftpd from a trusted source.",
  },
  {
    id: "proftpd-backdoor",
    product: /proftpd/i,
    affected: (_v, raw) => /^1\.3\.3c\b/i.test(raw),
    severity: "critical",
    title: "ProFTPD 1.3.3c (backdoored release)",
    detail: "Some copies of this release contained a backdoor allowing remote command execution.",
    recommendation: "Upgrade ProFTPD from a trusted source.",
  },
  {
    id: "proftpd-modcopy",
    product: /proftpd/i,
    affected: (v) => eq(v, "1.3.5"),
    severity: "high",
    title: "ProFTPD 1.3.5 mod_copy file copy flaw",
    detail: "Unauthenticated users can copy files on the server, which can lead to remote code execution (CVE-2015-3306).",
    recommendation: "Upgrade ProFTPD or disable mod_copy.",
  },
  {
    id: "apache-path-traversal",
    product: /apache httpd/i,
    affected: (v) => eq(v, "2.4.49") || eq(v, "2.4.50"),
    severity: "critical",
    title: "Apache httpd path traversal / remote code execution",
    detail: "Apache 2.4.49 and 2.4.50 allow reading files outside the web root and, with CGI enabled, running commands (CVE-2021-41773, CVE-2021-42013).",
    recommendation: "Upgrade Apache to 2.4.51 or newer.",
  },
  {
    id: "apache-eol",
    product: /apache httpd/i,
    affected: (v) => v.length > 0 && lt(v, "2.4"),
    severity: "medium",
    title: "Apache httpd 2.2 or older (end of life)",
    detail: "Apache 2.2 stopped receiving security updates in 2018.",
    recommendation: "Upgrade to Apache 2.4 or update the device's firmware.",
  },
  {
    id: "openssh-regresshion",
    product: /openssh/i,
    // Only the portable release for Linux and similar systems has a "p" in its version. macOS, OpenBSD and Windows don't
    affected: (v, raw) => /^\d+\.\d+p\d/.test(raw) && gte(v, "8.5") && lt(v, "9.8"),
    severity: "high",
    // Linux distributions fixed it without changing the version, so theirs says little
    distroSeverity: "low",
    title: "OpenSSH version affected by “regreSSHion”",
    detail: "OpenSSH 8.5p1 to 9.7p1 on glibc Linux has a race condition that can allow unauthenticated remote code execution as root (CVE-2024-6387).",
    recommendation: "Install system updates (OpenSSH 9.8p1 or a patched distribution package).",
  },
  {
    id: "openssh-old",
    product: /openssh/i,
    affected: (v) => v.length > 0 && lt(v, "7.4"),
    severity: "medium",
    title: "Very old OpenSSH",
    detail: "OpenSSH releases before 7.4 (2016) have multiple known vulnerabilities and weak default algorithms.",
    recommendation: "Update the operating system or firmware.",
  },
  {
    id: "dropbear-old",
    product: /dropbear/i,
    affected: (v) => v.length > 0 && lt(v, "2016.74"),
    severity: "medium",
    title: "Old Dropbear SSH server",
    detail: "Dropbear before 2016.74 has remote code execution bugs (CVE-2016-7406 and related). Common in old router and IoT firmware.",
    recommendation: "Update the device's firmware.",
  },
  {
    id: "samba-sambacry",
    product: /samba/i,
    affected: (v) =>
      (gte(v, "3.5.0") && lt(v, "4.4.14")) || (gte(v, "4.5.0") && lt(v, "4.5.10")) || (gte(v, "4.6.0") && lt(v, "4.6.4")),
    severity: "high",
    title: "Samba version affected by “SambaCry”",
    detail: "Samba 3.5.0 up to 4.4.13, 4.5.9 and 4.6.3 lets a client with write access to a share run code on the server (CVE-2017-7494). Common on older NAS boxes.",
    recommendation: "Update the NAS or server; until then, avoid writable shares.",
  },
  {
    id: "iis6",
    product: /microsoft iis/i,
    affected: (v) => v.length > 0 && lt(v, "7"),
    severity: "critical",
    title: "Microsoft IIS 6 or older",
    detail: "IIS 6.0 is long unsupported and has an unpatched remote code execution flaw (CVE-2017-7269).",
    recommendation: "Retire or isolate this server.",
  },
  {
    id: "nginx-old",
    product: /^nginx$/i,
    affected: (v) => v.length > 1 && lt(v, "1.20"),
    severity: "low",
    title: "Outdated nginx web server",
    detail: "nginx older than 1.20 (2021) no longer gets security fixes; embedded devices often ship it unpatched for years.",
    recommendation: "Check for a firmware or software update.",
  },
];

const DISTRO_TAG = /debian|ubuntu|raspbian|el\d|fedora|centos|red ?hat|alpine|suse/i;

export function versionFindings(mac: string, deviceName: string, ip: string, ports: OpenPort[]): Finding[] {
  const out: Finding[] = [];
  for (const p of ports) {
    if (!p.product || !p.version) continue;
    for (const r of RULES) {
      if (!r.product.test(p.product)) continue;
      if (!r.affected(parseVersion(p.version), p.version)) continue;
      const patched = DISTRO_TAG.test(`${p.version} ${p.extrainfo ?? ""}`);
      out.push({
        id: `version:${r.id}:${mac}:${p.port}`,
        severity: patched ? (r.distroSeverity ?? r.severity) : r.severity,
        category: "service",
        title: `${r.title} on ${deviceName}`,
        detail:
          `${ip}:${p.port} reports ${p.product} ${p.version}. ${r.detail}` +
          (patched ? " This build comes from a Linux distribution, which may already include the fix, so check for updates to confirm." : ""),
        recommendation: r.recommendation,
        deviceMac: mac,
        basis: `${p.product} ${p.version}`,
        subject: deviceName,
      });
      break; // one version finding per port is enough
    }
  }
  return out;
}
