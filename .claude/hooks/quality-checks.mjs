/**
 * Runs when Claude Code is about to finish, from .claude/settings.json. If the types, lint or tests fail, it sends Claude
 * back to fix them. After a few failed tries in a row it lets Claude finish and warns the person instead, so a problem
 * Claude can't fix doesn't trap it. Code that already passed isn't checked again.
 */
import { spawn, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const CHECKS = ["typecheck", "lint", "test"];
const TRIES = 3;
/** Less than the hook's own timeout in settings.json. Claude Code lets Claude finish if that one is reached */
const LIMIT_MS = Number(process.env.QUALITY_CHECKS_LIMIT_MS ?? 240_000);
const LONGEST_OUTPUT = 6_000;

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] });
const gitPath = (cwd, ...args) => fs.realpathSync(path.resolve(cwd, git(cwd, "rev-parse", ...args).trim()));

/** The folder to check: this one, or the worktree of it that Claude has moved to. */
function findRoot(cwd) {
  const own = path.resolve(import.meta.dirname, "../..");
  try {
    if (cwd && gitPath(cwd, "--git-common-dir") === gitPath(own, "--git-common-dir")) return gitPath(cwd, "--show-toplevel");
  } catch {
    /* not in a repository */
  }
  return own;
}

/** Changes whenever a file that could affect the checks does, whether or not it's committed. */
function fingerprint(root) {
  const hash = createHash("sha256").update(process.version);
  const files = git(root, "ls-files", "-z", "--cached", "--others", "--exclude-standard").split("\0");
  for (const file of [...new Set(files)].sort((a, b) => (a < b ? -1 : 1))) {
    if (!file || /^[^/]+\.md$/.test(file)) continue; // the README and such. A test reads one in docs/
    let content = "missing";
    try {
      content = createHash("sha256").update(fs.readFileSync(path.join(root, file))).digest("hex");
    } catch {
      /* deleted, or a folder */
    }
    hash.update(`${file}\0${content}\0`);
  }
  return hash.digest("hex");
}

const running = new Set();
function stop(child) {
  try {
    process.kill(-child.pid, "SIGKILL"); // with everything it started
  } catch {
    /* it has ended */
  }
}
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"])
  process.on(signal, () => {
    running.forEach(stop);
    process.exit(1);
  });

/** Gives null if it passes, or else what it printed. */
function run(root, check) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["--run", check], { cwd: root, detached: true, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, NO_COLOR: "1", FORCE_COLOR: "0" } });
    running.add(child);
    let output = "";
    const add = (text) => (output = (output + text).slice(-1_000_000));
    child.stdout.setEncoding("utf8").on("data", add);
    child.stderr.setEncoding("utf8").on("data", add);
    const timer = setTimeout(() => {
      add(`\nStopped, because it took longer than ${LIMIT_MS / 1000} seconds.`);
      stop(child);
    }, LIMIT_MS);
    const done = (passed) => {
      clearTimeout(timer);
      running.delete(child);
      resolve(passed ? null : output);
    };
    child.on("error", (e) => {
      add(e.message);
      done(false);
    });
    child.on("close", (code) => done(code === 0));
  });
}

/** Only the failures, where the test runner lists them, and only the end if that's still long. */
function shorten(output) {
  const at = output.lastIndexOf("failing tests:");
  const text = (at < 0 ? output : output.slice(at)).trim();
  return text.length <= LONGEST_OUTPUT ? text : `[…]\n${text.slice(-LONGEST_OUTPUT)}`;
}

const attempt = (get, otherwise) => {
  try {
    return get();
  } catch {
    return otherwise;
  }
};
const answer = (result) => process.stdout.write(JSON.stringify(result));

const input = attempt(() => JSON.parse(fs.readFileSync(0, "utf8")), null) ?? {};
const root = findRoot(input.cwd);
// In the git folder, so each worktree has its own and it's never committed
const stateFile = attempt(() => path.resolve(root, git(root, "rev-parse", "--git-path", "claude-quality-checks.json").trim()), null);
const state = attempt(() => JSON.parse(fs.readFileSync(stateFile, "utf8")), null) ?? {};
const save = (changes) => attempt(() => fs.writeFileSync(stateFile, JSON.stringify({ ...state, ...changes })));
const code = attempt(() => fingerprint(root), null);

// While planning, Claude isn't allowed to fix anything
if (input.permission_mode !== "plan" && (code === null || state.passed !== code)) {
  const scripts = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).scripts ?? {};
  const checks = CHECKS.filter((check) => scripts[check]);
  const outputs = await Promise.all(checks.map((check) => run(root, check)));
  const failed = checks.filter((_, i) => outputs[i] !== null);

  if (!failed.length) {
    // Unless something changed meanwhile, which may not have been checked
    save({ passed: code !== null && attempt(() => fingerprint(root), null) === code ? code : undefined, tries: undefined, gaveUp: undefined });
  } else {
    // stop_hook_active says Claude is still going because of this hook, so these are tries in a row
    const session = input.session_id ?? "";
    const tries = (input.stop_hook_active && state.tries?.session === session ? state.tries.count : 0) + 1;
    const names = failed.join(", ");
    if (tries >= TRIES || (code !== null && state.gaveUp === code)) {
      save({ tries: undefined, gaveUp: code ?? undefined });
      answer({ systemMessage: `The quality checks are still failing (${names}), and Claude was allowed to finish anyway. Don't rely on this code until they pass.` });
    } else {
      save({ tries: { session, count: tries } });
      const details = checks.flatMap((check, i) => (outputs[i] === null ? [] : [`## ${check}\n\n${shorten(outputs[i])}`]));
      answer({
        decision: "block",
        reason: `The quality checks failed (${names}), so the work isn't finished. This is failed try ${tries} of ${TRIES}.\n\nFix the cause. Don't skip, delete or weaken a check or test to make it pass. If the cause isn't part of your work, such as the person's own unfinished edit, leave it alone and tell them.\n\n${details.join("\n\n")}`,
      });
    }
  }
}
