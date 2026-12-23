import type { RouterAdapter, RouterLogin, RouterSignIn } from "./adapter.ts";
import type { RouterClient } from "./client.ts";
import { CertificateChangedError, readCertificate, secureRequest, type SecureRouter } from "./secure.ts";

const DEFAULT_TIMEOUT_MS = 10_000;

/** Why signing in didn't work, in words for people. */
export class SignInError extends Error {
  /** Set when trying again won't help until the person does something. Repeating a wrong password can lock them out. */
  readonly final: boolean;
  constructor(message: string, { final = false } = {}) {
    super(message);
    this.final = final;
  }
}

export type SigningIn = RouterAdapter & { signIn: RouterSignIn };

/** Signs in, does one thing, and always signs out again, so no session is left open. */
export async function withSession<T>(adapter: SigningIn, router: SecureRouter, login: RouterLogin, deadline: AbortSignal, use: (client: RouterClient) => Promise<T>): Promise<T> {
  const { signIn } = adapter;
  const within = (ms: number) => AbortSignal.any([deadline, AbortSignal.timeout(ms)]);
  let headers: Record<string, string>;
  try {
    headers = await signIn.open(
      { post: (path, form, extra) => secureRequest(router, { method: "POST", path, form, headers: extra }, within(DEFAULT_TIMEOUT_MS)) },
      login,
    );
  } catch (e) {
    if (e instanceof SignInError) throw e;
    if (e instanceof CertificateChangedError)
      throw new SignInError("The router’s certificate has changed, so your password wasn’t sent. That can follow a reset or an update. If you expected it, sign in again under Settings.", { final: true });
    throw new SignInError("The router didn’t answer at its secure address.");
  }
  const pages = new Map<string, Promise<string | null>>();
  try {
    return await use({
      get(path, { timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
        let page = pages.get(path);
        if (!page) pages.set(path, (page = secureRequest(router, { path, headers }, within(timeoutMs)).catch(() => null)));
        return page;
      },
    });
  } finally {
    // Not held to the deadline, so a slow scan still signs out
    await secureRequest(router, { path: signIn.signOutPath, headers }, AbortSignal.timeout(3000)).catch(() => {});
  }
}

/** The router's certificate, for the person to decide on. Sends nothing. */
export const routerCertificate = (adapter: SigningIn, ip: string, { port = adapter.signIn.port, limitMs = 10_000 } = {}) =>
  readCertificate(ip, port, AbortSignal.timeout(limitMs)).catch(() => {
    throw new SignInError(adapter.signIn.noSecureAddress);
  });

/** Tries a login the person just typed, on the router with the certificate they agreed to. Throws a SignInError if it's no good. */
export const checkLogin = (adapter: SigningIn, ip: string, login: RouterLogin, fingerprint: string, { port = adapter.signIn.port, limitMs = 25_000 } = {}) =>
  withSession(adapter, { ip, port, fingerprint }, login, AbortSignal.timeout(limitMs), async () => {});
