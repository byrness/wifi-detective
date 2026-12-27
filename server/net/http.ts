import http from "node:http";
import https from "node:https";

/** Far more than any device's description or reply */
const MAX_REPLY = 256 * 1024;

/** A device's reply, or an error if it's too long, so a broken or hostile device can't fill the memory. */
export async function readText(res: Response, max = MAX_REPLY): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of (res.body ?? []) as AsyncIterable<Uint8Array>) {
    size += chunk.length;
    if (size > max) throw new Error("The reply was too long"); // leaving the loop also closes the connection
    chunks.push(chunk);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

/**
 * Asks a web address for some text. Every request has a time limit and a size limit, and isn't sent on to another
 * address, so a device can't use a redirect to make the app contact somewhere else. Throws if there's no whole answer.
 */
export async function fetchText(url: string, { timeoutMs, maxBytes, ...request }: { timeoutMs: number; maxBytes?: number; method?: "POST"; headers?: Record<string, string>; body?: string }): Promise<{ ok: boolean; text: string }> {
  const res = await fetch(url, { ...request, signal: AbortSignal.timeout(timeoutMs), redirect: "error" });
  return { ok: res.ok, text: await readText(res, maxBytes) };
}

/**
 * Only looks at how the router answers. Over HTTPS its certificate has to be valid for `name`, so a router that made its
 * own keeps the ordinary link.
 */
export function peek(url: string, timeoutMs: number, name?: string): Promise<{ status: number; location?: string }> {
  return new Promise((resolve, reject) => {
    const options = { agent: false as const, signal: AbortSignal.timeout(timeoutMs) };
    const answered = (res: http.IncomingMessage) => {
      const status = res.statusCode ?? 0;
      resolve({ status, location: status >= 300 && status < 400 ? res.headers.location : undefined });
      res.destroy();
    };
    const req = url.startsWith("https:") ? https.get(url, { ...options, servername: name }, answered) : http.get(url, options, answered);
    req.on("error", reject);
  });
}
