// oxlint-disable-next-line no-restricted-imports -- accepts any certificate, so it stays in this one function
import http from "node:http";
// oxlint-disable-next-line no-restricted-imports -- as above
import https from "node:https";
import { probe } from "../net/tcp.ts";
import { mapLimit } from "./util.ts";
import type { OpenPort } from "../../shared/types.ts";

export const PORTS: Record<number, string> = {
  21: "FTP",
  22: "SSH",
  23: "Telnet",
  25: "SMTP",
  53: "DNS",
  80: "HTTP",
  139: "NetBIOS",
  443: "HTTPS",
  445: "SMB",
  515: "LPD (printer)",
  548: "AFP",
  554: "RTSP (video stream)",
  631: "IPP (printer)",
  1883: "MQTT",
  2375: "Docker API",
  3306: "MySQL",
  3389: "RDP",
  5000: "UPnP / web",
  5432: "PostgreSQL",
  5900: "VNC",
  6379: "Redis",
  7547: "TR-069 (ISP remote mgmt)",
  8000: "HTTP alt (some cameras)",
  8008: "HTTP alt (Chromecast)",
  8080: "HTTP alt",
  8443: "HTTPS alt",
  8554: "RTSP alt (video stream)",
  8888: "HTTP alt",
  9100: "JetDirect (printer)",
  9200: "Elasticsearch",
  27017: "MongoDB",
  34567: "DVR service (Xiongmai)",
  37777: "Dahua DVR",
  62078: "iPhone sync (lockdownd)",
};

/** Grab the Server header / page title from a web port to help identify the device. */
function httpBanner(ip: string, port: number): Promise<string | undefined> {
  const secure = port === 443 || port === 8443;
  return new Promise((resolve) => {
    const req = (secure ? https : http).get(
      // Local devices use self-signed certs; we only read a banner, never send data.
      { host: ip, port, path: "/", timeout: 2000, rejectUnauthorized: false },
      (res) => {
        const server = res.headers.server;
        const isHtml = String(res.headers["content-type"] ?? "").includes("html");
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => {
          body += chunk;
          if (!isHtml || body.length > 20_000) res.destroy();
        });
        const finish = () => {
          const title = body.match(/<title[^>]*>([^<]{1,80})<\/title>/i)?.[1]?.trim();
          resolve([title, server].filter(Boolean).join(" · ") || undefined);
        };
        res.on("end", finish);
        res.on("close", finish);
      },
    );
    req.on("timeout", () => req.destroy());
    req.on("error", () => resolve(undefined));
  });
}

export async function scanPorts(
  ips: string[],
  onProgress: (done: number, total: number) => void,
): Promise<Map<string, OpenPort[]>> {
  const ports = Object.keys(PORTS).map(Number);
  // One port across every device, then the next, so no single device gets a burst it would partly ignore
  const jobs = ports.flatMap((port) => ips.map((ip) => ({ ip, port })));
  const result = new Map<string, OpenPort[]>(ips.map((ip) => [ip, []]));

  await mapLimit(
    jobs,
    128,
    async ({ ip, port }) => {
      if ((await probe(ip, port, 900)) || (await probe(ip, port, 900))) result.get(ip)!.push({ port, service: PORTS[port]! });
    },
    (done) => onProgress(done, jobs.length),
  );

  const webJobs = [...result].flatMap(([ip, open]) =>
    open.filter((p) => [80, 443, 8000, 8080, 8443, 8888, 5000].includes(p.port)).map((p) => ({ ip, p })),
  );
  await mapLimit(webJobs, 16, async ({ ip, p }) => {
    p.banner = await httpBanner(ip, p.port);
  });

  for (const open of result.values()) open.sort((a, b) => a.port - b.port);
  return result;
}
