import fs from "node:fs";
import { finishedText, printed, run, type Outcome } from "../net/command.ts";
import { mapLimit } from "./util.ts";
import type { NmapResult, NmapService, OpenPort, ToolStatus } from "../../shared/types.ts";

// GUI-launched servers often lack Homebrew on PATH, so check the usual install locations too
const CANDIDATES = ["/opt/homebrew/bin/nmap", "/usr/local/bin/nmap", "/opt/local/bin/nmap", "/usr/bin/nmap"];
const BREW = ["/opt/homebrew/bin/brew", "/usr/local/bin/brew"];

let cached: ToolStatus | null = null;

export async function detectTools(): Promise<ToolStatus> {
  let path: string | null = CANDIDATES.find((p) => fs.existsSync(p)) ?? null;
  if (!path) path = printed(await run("which", ["nmap"])).trim() || null;
  let version: string | null = null;
  if (path) version = printed(await run(path, ["--version"])).match(/Nmap version ([\d.]+)/)?.[1] ?? null;
  cached = {
    nmap: { installed: !!path && !!version, version, path: version ? path : null },
    brew: BREW.some((p) => fs.existsSync(p)),
    checkedAt: new Date().toISOString(),
  };
  return cached;
}

export function toolStatus(): ToolStatus {
  return cached ?? { nmap: { installed: false, version: null, path: null }, brew: false, checkedAt: new Date(0).toISOString() };
}

const decode = (s: string) =>
  s
    .replace(/&#xa;/gi, "\n")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");

export const attr = (tag: string, name: string) => {
  const m = tag.match(new RegExp(`\\s${name}="([^"]*)"`));
  return m ? decode(m[1]!) : null;
};

/** Parse nmap XML into open services per host IP. */
export function parseNmapXml(xml: string): Map<string, NmapService[]> {
  const hosts = new Map<string, NmapService[]>();
  for (const h of xml.matchAll(/<host\b[\s\S]*?<\/host>/g)) {
    const ip = h[0].match(/<address addr="([^"]+)" addrtype="ipv4"/)?.[1];
    if (!ip) continue;
    const services: NmapService[] = [];
    for (const m of h[0].matchAll(/<port protocol="tcp" portid="(\d+)">([\s\S]*?)<\/port>/g)) {
      const body = m[2]!;
      if (!/<state state="open"/.test(body)) continue;
      const svc = body.match(/<service\b[^>]*>/)?.[0] ?? "";
      services.push({
        port: Number(m[1]),
        name: attr(svc, "name"),
        product: attr(svc, "product"),
        version: attr(svc, "version"),
        extrainfo: attr(svc, "extrainfo"),
        ostype: attr(svc, "ostype"),
        cpe: body.match(/<cpe>([^<]+)<\/cpe>/)?.[1] ?? null,
        scripts: [...body.matchAll(/<script\b[^>]*>/g)].map((s) => ({ id: attr(s[0], "id") ?? "", output: (attr(s[0], "output") ?? "").trim() })),
      });
    }
    hosts.set(ip, services);
  }
  return hosts;
}

// Never add --allports: without it, -sV sends nothing to ports 9100-9107, where printers print whatever arrives
const BASE_ARGS = ["-sT", "-Pn", "-n", "-sV", "-T4"];

const gaveUp = (xml: string) => /<host\b[^>]*\stimedout="true"/.test(xml);

/**
 * What nmap found on a device, or null unless it finished and reported on it. Without that, an empty answer means the
 * check didn't happen, not that there was nothing to find.
 */
export function finishedServices(xml: string, ip: string): NmapService[] | null {
  return xml.includes("</nmaprun>") && !gaveUp(xml) ? (parseNmapXml(xml).get(ip) ?? null) : null;
}

const whyNot = (o: Outcome) => (o.ok ? "it stopped before it finished." : o.error.slice(0, 200));

/**
 * Runs nmap's full checks, then quicker ones if the device was too slow for those. nmap reports nothing at all about a
 * device it gives up on, and some never finish the full checks. `ask` runs nmap with these arguments and time limit.
 */
export async function identify(ip: string, ask: (args: string[], limitSeconds: number) => Promise<Outcome>): Promise<Pick<NmapResult, "status" | "note" | "services">> {
  const first = await ask(["--script", "default and safe"], 60);
  const full = finishedText(first) ?? "";
  const found = finishedServices(full, ip);
  if (found) return { status: "ok", services: found };
  if (!gaveUp(full)) return { status: "error", note: whyNot(first), services: [] };
  const second = await ask(["--version-light"], 60);
  const quick = finishedText(second) ?? "";
  const foundQuickly = finishedServices(quick, ip);
  if (!foundQuickly) return { status: "error", note: gaveUp(quick) ? "this device took too long to answer." : whyNot(second), services: [] };
  return {
    status: "ok",
    note: "This device was too slow for nmap’s full checks, so it ran quicker ones. Its safe security checks, such as spotting anonymous FTP, didn’t finish.",
    services: foundQuickly,
  };
}

/**
 * Deep scan: unprivileged nmap run against one device's known open ports — TCP connect scan, service/version
 * detection, and only scripts in both the "default" and "safe" categories. No root, nothing intrusive, no external lookups.
 */
export async function nmapServices(ip: string, ports: number[]): Promise<NmapResult> {
  const tools = await detectTools();
  const { path, version } = tools.nmap;
  if (!tools.nmap.installed || !path) return { status: "missing", services: [] };
  if (ports.length === 0) return { status: "skipped", version, note: "No open TCP ports to fingerprint.", services: [] };
  const result = await identify(ip, (args, limit) =>
    run(path, [...BASE_ARGS, ...args, "--host-timeout", `${limit}s`, "-p", ports.join(","), "-oX", "-", ip], (limit + 30) * 1000),
  );
  return { version, ...result };
}

/**
 * Regular scan: quick version detection (no scripts) for every device with open ports.
 * One nmap process per device so each only probes its own open ports; a few run in parallel.
 */
export async function nmapVersionScan(
  targets: Map<string, number[]>,
  onProgress: (done: number, total: number) => void,
): Promise<Map<string, NmapService[]> | null> {
  const tools = await detectTools();
  if (!tools.nmap.installed || !tools.nmap.path) return null;
  const entries = [...targets].filter(([, ports]) => ports.length > 0);
  const out = new Map<string, NmapService[]>();
  let done = 0;
  await mapLimit(entries, 6, async ([ip, ports]) => {
    const args = [...BASE_ARGS, "--version-light", "--host-timeout", "60s", "-p", ports.join(","), "-oX", "-", ip];
    try {
      const services = finishedServices(finishedText(await run(tools.nmap.path!, args, 90_000)) ?? "", ip);
      if (services) out.set(ip, services);
    } catch {
      /* leave this device with built-in results only */
    }
    onProgress(++done, entries.length);
  });
  return out;
}

/** Merge nmap's identification into the built-in port list (structured fields; the raw banner is kept). */
export function applyNmap(ports: OpenPort[], services: NmapService[]): OpenPort[] {
  return ports.map((p) => {
    const n = services.find((s) => s.port === p.port);
    if (!n || (!n.product && !n.version && !n.name)) return p;
    const generic = p.service === "Unknown" || p.service.startsWith("Dynamic");
    return {
      ...p,
      service: generic && n.name ? n.name : p.service,
      product: n.product,
      version: n.version,
      extrainfo: n.extrainfo,
      cpe: n.cpe,
      source: "nmap",
    };
  });
}

/** Human label for a port's software, preferring structured data. */
export function softwareLabel(p: OpenPort): string | undefined {
  const s = [p.product, p.version, p.extrainfo && `(${p.extrainfo})`].filter(Boolean).join(" ");
  return s || p.banner;
}
