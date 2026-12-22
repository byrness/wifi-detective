import { PORTS } from "./ports.ts";
import type { Device, Finding } from "../../shared/types.ts";

/** Findings from a scan of one device stop counting after this long, because the device may have changed since */
export const DEVICE_SCAN_STALE_DAYS = 30;

export const isStaleDeviceScan = (finishedAt: string) => Date.now() - Date.parse(finishedAt) > DEVICE_SCAN_STALE_DAYS * 86_400_000;

/** The TCP port a finding is about, if it's about one */
const tcpPort = (id: string): number | null => {
  if (id.startsWith("deep-adb-")) return 5555;
  const m = id.match(/^(?:version:.+:|deep-ftpanon-.+-|deep-telnet-.+-)(\d+)$/);
  return m ? Number(m[1]) : null;
};

/**
 * Whether a finding from a deep or privileged scan still stands after a newer network scan. The network scan is the
 * better answer for whatever it checks too: SNMP, the common ports, and their software when nmap ran.
 */
export function stillStands(f: Finding, scannedAt: string, device: Device, networkScan: { finishedAt: string; nmapUsed: boolean }): boolean {
  if (scannedAt >= networkScan.finishedAt) return true;
  if (f.id.startsWith("snmp-public:")) return false;
  const port = tcpPort(f.id);
  if (port === null || !(port in PORTS)) return true;
  const open = device.openPorts.find((p) => p.port === port);
  if (!open) return false;
  // Only trust nmap's silence about a version if it did identify the software this time
  return !(f.id.startsWith("version:") && networkScan.nmapUsed && open.version);
}
