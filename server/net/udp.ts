import dgram from "node:dgram";

/**
 * For a search of the network: says what went wrong, once for each kind of problem. Only the Mac's own errors have a
 * syscall, and a garbled reply isn't worth noting. Gives the code alone, because the message can include addresses.
 */
export function noteProblems(search: string) {
  const noted = new Set<string>();
  return (e?: Error | null) => {
    const { code, syscall } = (e ?? {}) as NodeJS.ErrnoException;
    if (!code || !syscall || noted.has(code)) return;
    noted.add(code);
    console.error(`${search} search had a problem:`, code);
  };
}

/** Sends one packet and waits for the device's answer. Null if there isn't one in time. */
export function udpQuery(ip: string, port: number, payload: Buffer, timeoutMs = 2000): Promise<Buffer | null> {
  return new Promise((resolve) => {
    const sock = dgram.createSocket("udp4");
    const timer = setTimeout(() => {
      sock.close();
      resolve(null);
    }, timeoutMs);
    sock.on("message", (msg, rinfo) => {
      if (rinfo.address !== ip) return;
      clearTimeout(timer);
      sock.close();
      resolve(msg);
    });
    sock.on("error", () => {
      clearTimeout(timer);
      sock.close();
      resolve(null);
    });
    sock.send(payload, port, ip);
  });
}

/** Error code from sending an ordinary Bonjour query, or null if it was sent. */
export function multicastError(): Promise<string | null> {
  return new Promise((resolve) => {
    const sock = dgram.createSocket("udp4");
    const done = (code: string | null) => {
      sock.close();
      resolve(code);
    };
    sock.once("error", (e: NodeJS.ErrnoException) => done(e.code ?? null));
    // DNS question: PTR _services._dns-sd._udp.local
    const labels = ["_services", "_dns-sd", "_udp", "local"].map((l) => Buffer.concat([Buffer.from([l.length]), Buffer.from(l)]));
    const query = Buffer.concat([Buffer.from([0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0]), ...labels, Buffer.from([0, 0, 12, 0, 1])]);
    sock.send(query, 5353, "224.0.0.251", (e) => done(e ? ((e as NodeJS.ErrnoException).code ?? null) : null));
  });
}
