import net from "node:net";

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

/** Error code from a TCP connection attempt, or null if it connected or got no reply in time. */
export function connectError(ip: string, port: number): Promise<string | null> {
  return new Promise((resolve) => {
    const sock = net.connect({ host: ip, port });
    const done = (code: string | null) => {
      sock.destroy();
      resolve(code);
    };
    sock.setTimeout(700, () => done(null));
    sock.once("connect", () => done(null));
    sock.once("error", (e: NodeJS.ErrnoException) => done(e.code ?? null));
  });
}

/** Raw printing ports. Printers print whatever arrives here, so never send them anything. */
export const RAW_PRINTING_PORTS: ReadonlySet<number> = new Set([9100, 9101, 9102, 9103, 9104, 9105, 9106, 9107]);

/**
 * Connect, listen for a greeting, and if the service stays quiet, nudge it with an HTTP request. Raw printing ports are
 * left alone, and give an empty greeting.
 */
export function greeting(ip: string, port: number): Promise<Buffer> {
  if (RAW_PRINTING_PORTS.has(port)) return Promise.resolve(Buffer.alloc(0));
  return new Promise((resolve) => {
    const sock = new net.Socket();
    let data = Buffer.alloc(0);
    let nudged = false;
    const finish = () => {
      sock.destroy();
      resolve(data);
    };
    sock.setTimeout(1500);
    sock.on("data", (chunk: Buffer) => {
      data = Buffer.concat([data, chunk]);
      if (data.length > 4096) finish();
    });
    sock.on("timeout", () => {
      if (!nudged && data.length === 0) {
        nudged = true;
        sock.write(`GET / HTTP/1.0\r\nHost: ${ip}\r\n\r\n`);
        sock.setTimeout(1500);
      } else finish();
    });
    sock.on("end", finish);
    sock.on("error", finish);
    sock.connect(port, ip);
  });
}
