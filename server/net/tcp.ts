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

/** Connect, listen for a greeting, and if the service stays quiet, nudge it with an HTTP request. */
export function greeting(ip: string, port: number): Promise<Buffer> {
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
