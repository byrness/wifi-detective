import net from "node:net";
import { mapLimit } from "./util.ts";

/** True if the port accepts a connection within the time limit. */
export function probe(ip: string, port: number, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const sock = new net.Socket();
    const done = (open: boolean) => {
      sock.destroy();
      resolve(open);
    };
    sock.setTimeout(timeoutMs);
    sock.once("connect", () => done(true));
    sock.once("timeout", () => done(false));
    sock.once("error", () => done(false));
    sock.connect(port, ip);
  });
}

type Attempt = (port: number) => Promise<boolean>;

/**
 * Checks a short list of ports a few at a time, asking again when there's no answer. Small devices ignore many
 * connections when they arrive quickly, but answer nearly all of them at this pace.
 */
export async function checkGently(ports: number[], attempt: Attempt, { tries = 3, concurrency = 8 } = {}): Promise<number[]> {
  const open: number[] = [];
  let left = [...new Set(ports)];
  for (let i = 0; i < tries && left.length; i++) {
    const answers = await mapLimit(left, concurrency, attempt);
    open.push(...left.filter((_, n) => answers[n]));
    left = left.filter((_, n) => !answers[n]);
  }
  return open.sort((a, b) => a - b);
}

export interface SweepResult {
  /** Open ports that weren't already known */
  found: number[];
  /** Share of repeat checks on known-open ports that were answered (0–1), or null if none were known */
  answerRate: number | null;
}

/**
 * Tries every port quickly. Small devices ignore many connections in the first few seconds, then keep up, so the ports
 * tried first are tried again at the end. Ports already known to be open are also checked along the way: how often they
 * answer shows how far to trust the ports that didn't.
 */
export async function sweep(
  knownOpen: number[],
  attempt: Attempt,
  onProgress: (done: number, total: number, found: number) => void,
  { total = 65535, concurrency = 500, recheckEvery = 1000, repeatFirst = 5000 } = {},
): Promise<SweepResult> {
  const known = new Set(knownOpen);
  const jobs: { port: number; recheck: boolean }[] = [];
  let rechecks = 0;
  for (let port = 1; port <= total; port++) {
    if (!known.has(port)) jobs.push({ port, recheck: false });
    if (knownOpen.length && port % recheckEvery === 0) jobs.push({ port: knownOpen[rechecks++ % knownOpen.length]!, recheck: true });
  }
  for (let port = 1; port <= Math.min(repeatFirst, total); port++) if (!known.has(port)) jobs.push({ port, recheck: false });

  const found = new Set<number>();
  let answered = 0;
  await mapLimit(
    jobs,
    concurrency,
    async ({ port, recheck }) => {
      if (found.has(port) || !(await attempt(port))) return;
      if (recheck) answered++;
      else found.add(port);
    },
    (done) => {
      if (done % 1000 === 0 || done === jobs.length) onProgress(Math.min(done, total), total, found.size);
    },
  );
  return { found: [...found].sort((a, b) => a - b), answerRate: rechecks ? answered / rechecks : null };
}
