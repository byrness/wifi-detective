import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { beforeEach, test } from "node:test";
import { tempDir } from "./helpers.ts";

/** The hook that runs the checks before Claude Code may finish, in a made-up project whose checks fail on request. */

const source = path.resolve(import.meta.dirname, "../.claude");
const base = tempDir();
let n = 0;
let project: string;
let ran: string;

const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args], { cwd, stdio: "pipe" });
const write = (file: string, text: string, to = project) => fs.writeFileSync(path.join(to, file), text);
/** Makes these checks fail, and the others pass */
const failing = (...checks: string[]) => write("failing.txt", checks.join(" "));
const timesRun = (check: string) => fs.readFileSync(ran, "utf8").split("\n").filter((line) => line.startsWith(`${check} `)).length;

beforeEach(() => {
  project = path.join(base, `project-${n}`);
  ran = path.join(base, `ran-${n++}.txt`);
  fs.mkdirSync(path.join(project, ".claude/hooks"), { recursive: true });
  fs.copyFileSync(path.join(source, "hooks/quality-checks.mjs"), path.join(project, ".claude/hooks/quality-checks.mjs"));
  write("package.json", JSON.stringify({ scripts: Object.fromEntries(["typecheck", "lint", "test"].map((c) => [c, `node check.cjs ${c}`])) }));
  write(
    "check.cjs",
    `const fs = require("node:fs"), check = process.argv[2];
fs.appendFileSync(${JSON.stringify(ran)}, check + " " + process.cwd() + "\\n");
const failing = fs.readFileSync("failing.txt", "utf8").split(" ");
if (failing.includes("hang")) setInterval(() => {}, 1000);
else if (failing.includes(check)) {
  console.log("passing detail\\n" + "x".repeat(20000) + "\\nfailing tests:\\n" + check + " broke here");
  process.exitCode = 1;
}`,
  );
  write("code.ts", "one");
  write("notes.md", "one");
  failing();
  fs.writeFileSync(ran, "");
  git(project, "init", "-q");
});

interface Answer {
  decision?: string;
  reason?: string;
  systemMessage?: string;
}
/** Claude tries to finish. Gives null if it just may */
function finish(input: object | string = {}, env: Record<string, string> = {}): Promise<Answer | null> {
  return new Promise((resolve, reject) => {
    const hook = spawn(process.execPath, [path.join(project, ".claude/hooks/quality-checks.mjs")], { env: { ...process.env, ...env } });
    let out = "";
    let problems = "";
    hook.stdout.on("data", (d: Buffer) => (out += d.toString()));
    hook.stderr.on("data", (d: Buffer) => (problems += d.toString()));
    hook.on("close", (code) => (code === 0 ? resolve(out ? (JSON.parse(out) as Answer) : null) : reject(new Error(`exit ${code}: ${problems}`))));
    hook.stdin.end(typeof input === "string" ? input : JSON.stringify({ session_id: "a", cwd: project, stop_hook_active: false, ...input }));
  });
}
const again = { stop_hook_active: true };

test("Claude may finish if every check passes, and each is run", async () => {
  assert.equal(await finish(), null);
  assert.deepEqual(["typecheck", "lint", "test"].map(timesRun), [1, 1, 1]);
});

test("Claude is sent back if any check fails, with only the failures", async () => {
  for (const check of ["typecheck", "lint", "test"]) {
    failing(check);
    const { decision, reason } = (await finish())!;
    assert.equal(decision, "block");
    assert.match(reason!, new RegExp(`failed \\(${check}\\)[^]*## ${check}\\n\\nfailing tests:\\n${check} broke here$`));
    assert.doesNotMatch(reason!, /passing detail|xxx/);
  }
  failing("lint", "test");
  assert.match((await finish())!.reason!, /failed \(lint, test\)[^]*lint broke here[^]*test broke here/);
});

test("code that passed isn't checked again, even once it's committed, until a file changes", async () => {
  await finish();
  write("notes.md", "two");
  git(project, "add", ".");
  git(project, "commit", "-qm", "All of it");
  assert.equal(await finish(), null);
  assert.equal(timesRun("test"), 1);

  write("code.ts", "two");
  git(project, "commit", "-qam", "A committed change");
  await finish();
  assert.equal(timesRun("test"), 2);
  fs.mkdirSync(path.join(project, "docs"));
  write("docs/database.md", "a page that a test reads");
  await finish();
  assert.equal(timesRun("test"), 3);
  fs.rmSync(path.join(project, "code.ts"));
  await finish();
  assert.equal(timesRun("test"), 4);
});

test("code that failed is checked again, even if it hasn't changed", async () => {
  failing("test");
  await finish();
  assert.equal((await finish(again))!.decision, "block");
  assert.equal(timesRun("test"), 2);
});

test("after three failed tries in a row Claude may finish, and the person is warned", async () => {
  failing("test");
  assert.match((await finish())!.reason!, /failed try 1 of 3/);
  assert.match((await finish(again))!.reason!, /failed try 2 of 3/);
  const last = (await finish(again))!;
  assert.equal(last.decision, undefined);
  assert.match(last.systemMessage!, /still failing \(test\)/);

  // The same code only gives a warning, so asking a question about it doesn't start over
  assert.match((await finish())!.systemMessage!, /still failing/);
  // But a change does
  write("code.ts", "two");
  assert.match((await finish())!.reason!, /failed try 1 of 3/);
  failing();
  assert.equal(await finish(again), null);
});

test("tries are counted from the start for each new request and session", async () => {
  failing("test");
  await finish();
  await finish(again);
  assert.match((await finish())!.reason!, /failed try 1 of 3/);
  await finish(again);
  assert.match((await finish({ ...again, session_id: "b" }))!.reason!, /failed try 1 of 3/);
});

test("nothing is run while planning, when Claude can't change anything", async () => {
  failing("test");
  assert.equal(await finish({ permission_mode: "plan" }), null);
  assert.equal(timesRun("test"), 0);
});

test("a check that hangs is stopped and counts as failed", async () => {
  failing("hang");
  assert.match((await finish({}, { QUALITY_CHECKS_LIMIT_MS: "1000" }))!.reason!, /failed \(typecheck, lint, test\)[^]*took longer than 1 seconds/);
});

test("a worktree is checked itself, but another project isn't", async () => {
  git(project, "add", ".");
  git(project, "commit", "-qm", "All of it");
  const worktree = path.join(base, `worktree-${n}`);
  git(project, "worktree", "add", "-q", worktree);
  write("failing.txt", "lint", worktree);
  assert.match((await finish({ cwd: worktree }))!.reason!, /failed \(lint\)/);
  assert.equal(await finish(), null);

  const other = path.join(base, `other-${n}`);
  fs.mkdirSync(other);
  git(other, "init", "-q");
  failing("test");
  assert.match((await finish({ cwd: other }))!.reason!, /failed \(test\)/);
});

test("the checks still run if the details from Claude Code or the last result can't be read", async () => {
  failing("test");
  fs.writeFileSync(path.join(project, ".git/claude-quality-checks.json"), "garbled");
  assert.equal((await finish("garbled"))!.decision, "block");
});

test("the project's settings run the hook, with time for its own limit to be reached first", () => {
  const settings = JSON.parse(fs.readFileSync(path.join(source, "settings.json"), "utf8")) as { hooks: { Stop: { hooks: { command: string; timeout: number }[] }[] } };
  const { command, timeout } = settings.hooks.Stop[0]!.hooks[0]!;
  assert.equal(command, 'node "$CLAUDE_PROJECT_DIR/.claude/hooks/quality-checks.mjs"');
  const limit = Number(fs.readFileSync(path.join(source, "hooks/quality-checks.mjs"), "utf8").match(/\?\? ([\d_]+)\)/)![1]!.replaceAll("_", ""));
  assert.ok(limit / 1000 < timeout);
  const { scripts } = JSON.parse(fs.readFileSync(path.join(source, "../package.json"), "utf8")) as { scripts: Record<string, string> };
  for (const check of ["typecheck", "lint", "test"]) assert.ok(scripts[check], check);
});
