import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { tempDir } from "./helpers.ts";

/*
 * Each of these is a mistake that has happened, or nearly has. If a change to .oxlintrc.json or an update to oxlint stops
 * one from being caught, this fails.
 */

const ROOT = path.resolve(import.meta.dirname, "..");
const MISTAKES: Record<string, { rule: string; code: string }> = {
  "server/scanner/fetch.ts": { rule: "no-restricted-globals", code: `export const page = (url: string) => fetch(url);` },
  "server/scanner/https.ts": { rule: "no-restricted-imports", code: `import https from "node:https";\nexport const page = (url: string) => https.get(url);` },
  "server/routes/command.ts": { rule: "no-restricted-imports", code: `import { execFile } from "child_process";\nexport const list = () => execFile("arp", ["-an"]);` },
  "server/routers/any.ts": { rule: "no-restricted-properties", code: `export const either = (a: AbortSignal, b: AbortSignal) => AbortSignal.any([a, b]);` },
  "server/jobs/floating.ts": { rule: "no-floating-promises", code: `const save = async () => {};\nexport function done() {\n  save();\n}` },
  "server/jobs/misused.ts": { rule: "no-misused-promises", code: `const same = async () => true;\nexport const ok = () => (same() ? 1 : 2);` },
  "server/jobs/switch.ts": {
    rule: "switch-exhaustiveness-check",
    code: `export function say(s: "ok" | "error") {\n  switch (s) {\n    case "ok":\n      return 1;\n  }\n  return 0;\n}`,
  },
  "client/src/Hook.tsx": { rule: "rules-of-hooks", code: `import { useState } from "react";\nexport function A({ on }: { on: boolean }) {\n  if (on) useState(0);\n  return null;\n}` },
};
// Allowed, so a rule that flags everything would fail too
const FINE: Record<string, string> = {
  "server/net/fetch.ts": MISTAKES["server/scanner/fetch.ts"]!.code,
  "server/net/https.ts": MISTAKES["server/scanner/https.ts"]!.code,
  "server/scanner/type.ts": `import type { AddressInfo } from "node:net";\nexport const port = (a: AddressInfo) => a.port;`,
};

test("the linter catches mistakes that have been made before", () => {
  const dir = tempDir();
  fs.copyFileSync(path.join(ROOT, ".oxlintrc.json"), path.join(dir, ".oxlintrc.json"));
  fs.copyFileSync(path.join(ROOT, "tsconfig.json"), path.join(dir, "tsconfig.json"));
  fs.symlinkSync(path.join(ROOT, "node_modules"), path.join(dir, "node_modules"));
  for (const [file, code] of [...Object.entries(MISTAKES).map(([f, m]) => [f, m.code] as const), ...Object.entries(FINE)]) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), code);
  }
  const { stdout, stderr } = spawnSync(path.join(ROOT, "node_modules/.bin/oxlint"), ["--type-aware", "--format=json", "server", "client"], { cwd: dir, encoding: "utf8" });
  assert.ok(stdout.startsWith("{"), stdout + stderr);
  const { diagnostics } = JSON.parse(stdout) as { diagnostics: { code: string; filename: string }[] };
  const rules = (file: string) => diagnostics.filter((d) => d.filename.endsWith(file)).map((d) => d.code);
  for (const [file, { rule }] of Object.entries(MISTAKES)) assert.ok(rules(file).some((c) => c.includes(`(${rule})`)), `${rule} didn't catch ${file}: ${rules(file).join(", ") || "nothing"}`);
  for (const file of Object.keys(FINE)) assert.deepEqual(rules(file), [], file);
});
