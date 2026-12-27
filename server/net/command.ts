import { execFile, spawn, type ChildProcess } from "node:child_process";

const running = new Set<ChildProcess>();
let stopped = false;

/** Stop any ping, nmap or system command still running, so nothing outlives the app. */
export function stopCommands() {
  stopped = true;
  for (const child of running) child.kill();
}

/**
 * How a command ended. `ok` means it finished and reported success. The text of one that didn't has another name, so
 * nobody can use it without deciding what the failure means: saying nothing isn't the same as finding nothing.
 */
export type Outcome =
  | { ok: true; text: string }
  | {
      ok: false;
      error: string;
      /** It ended by itself, so what it printed is all it had to say. `ping` does this when nothing replies */
      finished: boolean;
      partial: string;
    };

/** Runs a command and waits for it. Never throws. */
export function run(cmd: string, args: string[], timeoutMs = 10_000): Promise<Outcome> {
  if (stopped) return Promise.resolve({ ok: false, error: "Wi-Fi Detective is closing", finished: false, partial: "" });
  return new Promise((resolve) => {
    const child = execFile(cmd, args, { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 }, (err, stdout) => {
      running.delete(child);
      // A number is the command's own exit code. Anything else means it never started or was stopped
      if (err) resolve({ ok: false, error: err.killed ? "It took too long" : err.message, finished: typeof err.code === "number" && !err.killed, partial: stdout });
      else resolve({ ok: true, text: stdout });
    });
    running.add(child);
  });
}

/** What a command printed however it ended, for when each line stands alone and a missing one means "not seen". */
export const printed = (o: Outcome) => (o.ok ? o.text : o.partial);

/** What a command printed if it ran to the end, even if it reports a failure. Null if it never started or was stopped. */
export const finishedText = (o: Outcome) => (o.ok ? o.text : o.finished ? o.partial : null);

export type Started = ReturnType<typeof startCommand>;

/** Starts a command that keeps running until whoever started it stops it. */
export const startCommand = (cmd: string, args: string[]) => spawn(cmd, args, { stdio: ["pipe", "pipe", "ignore"] });
