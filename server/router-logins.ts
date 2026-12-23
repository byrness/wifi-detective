import fs from "node:fs";
import path from "node:path";
import { dataDir } from "./db.ts";
import type { RouterLogin } from "./routers/adapter.ts";
import { SignInError } from "./routers/session.ts";

/**
 * Router passwords, for people who choose to save one. They're encrypted with a key macOS keeps in the Keychain, which
 * only the Mac app can use, so browser mode has none. They're in a file of their own rather than the database, so
 * database backups never hold a copy and removing one really removes it.
 */
export interface Vault {
  encrypt(text: string): Promise<string>;
  decrypt(secret: string): Promise<string>;
}

interface Saved {
  secret: string;
  /** The router's certificate the person agreed to trust. The password is only ever sent to a router that has it */
  fingerprint: string;
  /** Why the app has stopped using it, until the person signs in again */
  problem: string | null;
}

let vault: Vault | null = null;

export const setVault = (v: Vault | null) => void (vault = v);
/** Doesn't touch the Keychain, because macOS may ask about that, and most people never need it */
export const canSaveLogins = () => !!vault;

const file = () => path.join(dataDir(), "router-logins.json");

function read(): Record<string, Saved> {
  try {
    return JSON.parse(fs.readFileSync(file(), "utf8")) as Record<string, Saved>;
  } catch {
    return {};
  }
}

function write(all: Record<string, Saved>) {
  if (!Object.keys(all).length) return fs.rmSync(file(), { force: true });
  const temp = `${file()}.new`;
  fs.writeFileSync(temp, JSON.stringify(all), { mode: 0o600 });
  fs.renameSync(temp, file());
}

const own = (all: Record<string, Saved>, id: string) => (Object.hasOwn(all, id) ? all[id]! : null);

export const routerLogins = {
  /** What the dashboard may know: never the username or password */
  status(networkId: string): { saved: boolean; problem: string | null } {
    const s = own(read(), networkId);
    return { saved: !!s, problem: s?.problem ?? null };
  },
  /** Whether this is the certificate trusted before, or null if none was */
  knows(networkId: string, fingerprint: string): "same" | "changed" | null {
    const s = own(read(), networkId);
    return s && (s.fingerprint === fingerprint ? "same" : "changed");
  },
  async save(networkId: string, login: RouterLogin, fingerprint: string) {
    if (!vault) throw new Error("Passwords can only be saved in the Mac app");
    const secret = await vault.encrypt(JSON.stringify(login));
    write({ ...read(), [networkId]: { secret, fingerprint, problem: null } });
  },
  /** Null if there's none to use. Throws if it has stopped working, or macOS won't unlock it. */
  async open(networkId: string): Promise<{ login: RouterLogin; fingerprint: string } | null> {
    const s = own(read(), networkId);
    if (!s || !vault) return null;
    if (s.problem) throw new SignInError(s.problem, { final: true });
    return { login: JSON.parse(await vault.decrypt(s.secret)) as RouterLogin, fingerprint: s.fingerprint };
  },
  stop(networkId: string, problem: string) {
    const all = read();
    const s = own(all, networkId);
    if (s) write({ ...all, [networkId]: { ...s, problem } });
  },
  remove(networkId: string): boolean {
    const { [networkId]: gone, ...rest } = read();
    if (gone) write(rest);
    return !!gone;
  },
};
