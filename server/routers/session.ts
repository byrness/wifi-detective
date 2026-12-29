import type { RouterAdapter, RouterLogin, RouterSignIn } from "./adapter.ts";
import type { PageReader } from "../net/router-client.ts";
import { CertificateChangedError, readCertificate, secureRequest, type SecureRouter } from "./secure.ts";
import { within } from "../net/within.ts";

const DEFAULT_TIMEOUT_MS = 10_000;

/** Why signing in didn't work, in words for people. */
export class SignInError extends Error {
  /** Set when trying again won't help until the person does something. Repeating a wrong password can lock them out. */
  readonly final: boolean;
  /** Set when the router may have signed in anyway, so there may be a session to end */
  readonly unclear: boolean;
  constructor(message: string, { final = false, unclear = false } = {}) {
    super(message);
    this.final = final;
    this.unclear = unclear;
  }
}

export type SigningIn = RouterAdapter & { signIn: RouterSignIn };

/**
 * Signs in, does one thing, and always signs out again, so no session is left open. When it isn't clear whether signing
 * in worked, it asks the router to sign out all the same.
 */
export async function withSession<T>(adapter: SigningIn, router: SecureRouter, login: RouterLogin, deadline: AbortSignal, use: (client: PageReader) => Promise<T>): Promise<T> {
  const { signIn } = adapter;
  let headers: Record<string, string> = signIn.headers ?? {};
  // Not held to the deadline, so a slow scan still signs out
  const signOut = () => secureRequest(router, { path: signIn.signOutPath, headers }, AbortSignal.timeout(3000)).catch(() => {});
  try {
    headers = await signIn.open(
      { post: (path, form, extra) => secureRequest(router, { method: "POST", path, form, headers: extra }, within(deadline, DEFAULT_TIMEOUT_MS)) },
      login,
    );
  } catch (e) {
    if (e instanceof SignInError) {
      if (e.unclear) await signOut();
      throw e;
    }
    if (e instanceof CertificateChangedError)
      throw new SignInError("The router’s certificate has changed, so your password wasn’t sent. That can follow a reset or an update. If you expected it, sign in again under Settings.", { final: true });
    await signOut(); // it may have signed in, but been too slow to say so
    throw new SignInError("The router didn’t answer at its secure address.");
  }
  const pages = new Map<string, Promise<string | null>>();
  try {
    return await use({
      get(path, { timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
        let page = pages.get(path);
        if (!page) pages.set(path, (page = secureRequest(router, { path, headers }, within(deadline, timeoutMs)).catch(() => null)));
        return page;
      },
    });
  } finally {
    await signOut();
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
