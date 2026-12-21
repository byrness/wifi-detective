import { execFile, type ChildProcess } from "node:child_process";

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

/** "2:0:a:0:0:1" -> "02:00:0a:00:00:01" */
export function normalizeMac(mac: string): string {
  return mac
    .toLowerCase()
    .split(/[:-]/)
    .map((p) => p.padStart(2, "0"))
    .join(":");
}

/** Locally-administered bit set => MAC is randomized/private (common on modern phones & laptops). */
export function isRandomizedMac(mac: string): boolean {
  const first = parseInt(mac.slice(0, 2), 16);
  return (first & 0b10) !== 0;
}

/** Run async tasks with a concurrency limit. */
export async function mapLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
  onDone?: (completed: number) => void,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  let completed = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]!, i);
      onDone?.(++completed);
    }
  });
  await Promise.all(workers);
  return results;
}
