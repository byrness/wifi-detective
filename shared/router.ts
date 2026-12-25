import type { ScanResult } from "./types.ts";

/**
 * The address of the router's own settings page, or null if the scan didn't find one. HTTPS comes first, even though
 * most routers' certificates cause a browser warning, because people type a password there.
 */
export function routerPage(scan: Pick<ScanResult, "network" | "devices"> | null): string | null {
  const ip = scan?.network.gateway;
  if (!ip || !/^\d+(\.\d+){3}$/.test(ip)) return null;
  const direct = scan.network.routerPage;
  if (direct && /^https?:$/.test(URL.parse(direct)?.protocol ?? "") && URL.parse(direct)?.hostname === ip) return direct;
  const router = scan.devices.find((d) => d.isGateway);
  const answers = (port: number) => router?.openPorts.some((p) => p.port === port && p.ipv6 !== "only");
  return answers(443) ? `https://${ip}/` : answers(80) ? `http://${ip}/` : null;
}
