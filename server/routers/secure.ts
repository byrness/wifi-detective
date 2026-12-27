// oxlint-disable-next-line no-restricted-imports -- recognizes a router by its certificate, so it has to make its own connection
import http from "node:http";
// oxlint-disable-next-line no-restricted-imports -- as above
import tls from "node:tls";
import type { RouterCertificate } from "../../shared/types.ts";

const MAX_PAGE = 3_000_000;

/** A router's secure address. Its certificate is one it made itself, so it's recognized by fingerprint instead. */
export interface SecureRouter {
  ip: string;
  port: number;
  /** SHA-256 of the certificate the person agreed to trust */
  fingerprint: string;
}

export class CertificateChangedError extends Error {}

/** Connects, and gives the fingerprint of whichever router answered. Nothing is sent to it. */
function connect(ip: string, port: number, signal: AbortSignal): Promise<{ socket: tls.TLSSocket; fingerprint: string }> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    // Routers sign their own certificates, so no authority can vouch for one. Callers compare the fingerprint instead.
    const socket = tls.connect({ host: ip, port, rejectUnauthorized: false });
    const stop = () => socket.destroy(new Error("The router took too long to reply"));
    signal.addEventListener("abort", stop, { once: true });
    socket.on("close", () => signal.removeEventListener("abort", stop));
    socket.on("error", reject);
    socket.once("secureConnect", () => {
      const fingerprint = socket.getPeerCertificate().fingerprint256;
      if (fingerprint) return resolve({ socket, fingerprint });
      socket.destroy();
      reject(new Error("The router has no certificate"));
    });
  });
}

/** The certificate to show the person before anything is sent. */
export async function readCertificate(ip: string, port: number, signal: AbortSignal): Promise<Omit<RouterCertificate, "known">> {
  const { socket, fingerprint } = await connect(ip, port, signal);
  const { subject, issuer, valid_to } = socket.getPeerCertificate();
  const verified = socket.authorized;
  socket.destroy();
  const text = (v: unknown) => (typeof v === "string" && v ? v.slice(0, 100) : null);
  const expires = new Date(valid_to);
  return { fingerprint, name: text(subject?.CN), issuer: text(issuer?.CN), expires: isNaN(+expires) ? null : expires.toISOString(), verified };
}

/** Asks for a page. The certificate is checked before anything is sent, so a password never reaches another device. */
export async function secureRequest(
  router: SecureRouter,
  { method = "GET", path, headers = {}, form }: { method?: "GET" | "POST"; path: string; headers?: Record<string, string>; form?: Record<string, string> },
  signal: AbortSignal,
): Promise<string | null> {
  if (!path.startsWith("/")) throw new Error("A page's path starts with /");
  const { socket, fingerprint } = await connect(router.ip, router.port, signal);
  if (fingerprint !== router.fingerprint) {
    socket.destroy();
    throw new CertificateChangedError("The router’s certificate has changed");
  }
  const body = form && new URLSearchParams(form).toString();
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: router.ip,
        port: router.port,
        method,
        path,
        signal,
        createConnection: () => socket,
        headers: { ...headers, Connection: "close", ...(body !== undefined && { "Content-Type": "application/x-www-form-urlencoded", "Content-Length": Buffer.byteLength(body) }) },
      },
      (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => {
          text += chunk;
          if (text.length > MAX_PAGE) res.destroy();
        });
        res.on("error", () => resolve(null));
        res.on("close", () => {
          socket.destroy();
          resolve(res.statusCode === 200 && res.complete && text.length <= MAX_PAGE ? text : null);
        });
      },
    );
    req.on("error", (e) => {
      socket.destroy();
      reject(e);
    });
    req.end(body);
  });
}
