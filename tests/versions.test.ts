import assert from "node:assert/strict";
import { test } from "node:test";
import { versionFindings } from "../server/scanner/versions.ts";
import { PRINTER } from "./helpers.ts";

const ssh = (version: string, extrainfo: string | null = null) =>
  versionFindings(PRINTER, "Example", "192.0.2.2", [{ port: 22, service: "ssh", product: "OpenSSH", version, extrainfo }])
    .filter((f) => /regreSSHion|6387/.test(JSON.stringify(f)))
    .map((f) => f.severity);

test("regreSSHion is only reported where it could be true", () => {
  assert.deepEqual(ssh("9.6p1"), ["high"]);
  assert.deepEqual(ssh("8.5p1"), ["high"]);
  for (const v of ["9.8p1", "9.9p2", "8.4p1"]) assert.deepEqual(ssh(v), [], v);
  // macOS and OpenBSD leave out the "p", and Windows has its own name. None of them have the bug
  for (const v of ["9.6", "9.7", "for_Windows_8.6"]) assert.deepEqual(ssh(v), [], v);
});

test("a Linux distribution's own build may already have the fix, so it only counts a little", () => {
  assert.deepEqual(ssh("9.6p1 Ubuntu 3ubuntu13.5", "Ubuntu Linux; protocol 2.0"), ["low"]);
  assert.deepEqual(ssh("9.2p1 Debian 2+deb12u3"), ["low"]);
});
