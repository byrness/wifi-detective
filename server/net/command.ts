import { execFile, spawn, type ChildProcess } from "node:child_process";

const running = new Set<ChildProcess>();
let stopped = false;

/** Stop any ping, nmap or system command still running, so nothing outlives the app. */
export function stopCommands() {
  stopped = true;
  for (const child of running) child.kill();
}

export function run(cmd: string, args: string[], timeoutMs = 10_000): Promise<string> {
  if (stopped) return Promise.reject(new Error("Wi-Fi Detective is closing"));
  return new Promise((resolve, reject) => {
    const child = execFile(cmd, args, { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 }, (err, stdout) => {
      running.delete(child);
      if (err && !stdout) reject(err);
      else resolve(stdout);
    });
    running.add(child);
  });
}

export type Started = ReturnType<typeof startCommand>;

/** Starts a command that keeps running until whoever started it stops it. */
export const startCommand = (cmd: string, args: string[]) => spawn(cmd, args, { stdio: ["pipe", "pipe", "ignore"] });
