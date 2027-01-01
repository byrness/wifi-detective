import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { classifyDevice } from "../server/scanner/analyze.ts";
import type { AppState, ScanResult } from "../shared/types.ts";

const ROOT = path.resolve(import.meta.dirname, "..");
const page = fs.readFileSync(path.join(ROOT, "site/index.html"), "utf8");
const all = (re: RegExp, text = page) => [...text.matchAll(re)].map((m) => m[1]!);

describe("the website", () => {
  test("lists every section in both menus, in the order they come", () => {
    const sections = all(/<section id="([^"]+)"/g);
    assert.ok(sections.includes("cameras"));
    for (const menu of ["tabs", "sidebar"]) {
      const nav = page.match(new RegExp(`<nav data-nav="${menu}"[\\s\\S]*?</nav>`))?.[0] ?? "";
      assert.deepEqual(all(/href="#([^"]+)"/g, nav), sections, menu);
    }
  });

  test("only shows screenshots that exist, at their real size", () => {
    const images = [...page.matchAll(/<img src="\.\/screenshots\/([^"]+)" width="(\d+)" height="(\d+)"/g)];
    assert.equal(images.length, all(/(<img )/g).length);
    for (const [, name, width, height] of images) {
      const png = fs.readFileSync(path.join(ROOT, "docs/screenshots", name!));
      assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [Number(width), Number(height)], name);
    }
  });

  test("says what camera detection can't do", () => {
    const cameras = page.match(/<section id="cameras"[\s\S]*?<\/section>/)?.[0] ?? "";
    assert.match(cameras, /same network as your Mac/);
    assert.match(cameras, /doesn’t prove there are none/);
  });
});

describe("the demo network", () => {
  let demo: ChildProcess;
  let scan: ScanResult;
  before(async () => {
    demo = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", "--import", "tsx", "server/demo.ts"], { cwd: ROOT, env: { ...process.env, PORT: "0" }, stdio: ["ignore", "pipe", "inherit"] });
    const url = await new Promise<string>((resolve, reject) => {
      let said = "";
      demo.stdout!.on("data", (chunk) => {
        said += chunk;
        const found = said.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
        if (found) resolve(found);
      });
      demo.on("error", reject);
      demo.on("exit", () => reject(new Error(`The demo stopped: ${said}`)));
    });
    scan = ((await (await fetch(`${url}/api/state`)).json()) as AppState).lastScan!;
  }, { timeout: 30_000 });
  after(async () => {
    if (demo.exitCode !== null || demo.signalCode !== null) return;
    const ended = new Promise((r) => demo.once("exit", r));
    demo.kill(); // it deletes its temporary folder as it stops
    await ended;
  });

  test("has an untrusted camera that's flagged, and a trusted one that isn't", () => {
    const cameras = scan.devices.filter((d) => d.kind === "camera");
    assert.deepEqual(cameras.map((d) => [d.hostname, d.trusted, !!d.onvif?.video]), [["front-door-cam", true, false], ["device-5316", false, true]]);
    assert.deepEqual(scan.findings.filter((f) => f.id.startsWith("device-camera:")).map((f) => f.deviceMac), [cameras[1]!.mac]);
  });

  test("has a camera whose ONVIF answer is enough to recognize it, without its video port", () => {
    const camera = scan.devices.find((d) => d.hostname === "device-5316")!;
    const noVideoPort = { ...camera, openPorts: camera.openPorts.filter((p) => p.port !== 554) };
    assert.equal(classifyDevice(noVideoPort), "camera");
    assert.notEqual(classifyDevice({ ...noVideoPort, onvif: undefined }), "camera");
  });

  test("matches the overview drawn on the website", () => {
    const issues = scan.findings.filter((f) => ["critical", "high", "medium"].includes(f.severity));
    const risky = new Set(issues.map((f) => f.deviceMac));
    const stat = (label: string) => Number(page.match(new RegExp(`>${label}</dt>\\s*<dd[^>]*>(\\d+)<`))?.[1]);
    assert.ok(page.includes(`aria-label="Security score ${scan.score} out of 100"`));
    assert.ok(page.includes(`stroke-dasharray="${scan.score} 100"`));
    assert.match(page, new RegExp(`tabular-nums sm:text-4xl">${scan.score}<`));
    assert.equal(stat("Devices online"), scan.devices.length);
    assert.equal(stat("New"), scan.devices.filter((d) => d.isNew).length);
    assert.equal(stat("Not trusted"), scan.devices.filter((d) => !d.trusted).length);
    assert.equal(stat("Issues"), issues.length);

    const color = { issue: "amber-400", trusted: "sky-400", untrusted: "slate-400" };
    const drawn = [...page.matchAll(/<rect x="(\d+)" y="(\d+)" width="16" height="16" rx="2.5" class="fill-([a-z]+-\d+)"/g)].map(([, x, y, fill]) => `${(Number(y) / 20) * 32 + Number(x) / 20} ${fill}`);
    const real = scan.devices.map((d) => `${d.ip.split(".")[3]} ${color[risky.has(d.mac) ? "issue" : d.trusted ? "trusted" : "untrusted"]}`);
    assert.deepEqual(drawn.sort(), real.sort());
    assert.ok(page.includes(`${scan.devices.length} answered, and ${scan.devices.filter((d) => risky.has(d.mac)).length} of those have an issue.`));
  });
});
