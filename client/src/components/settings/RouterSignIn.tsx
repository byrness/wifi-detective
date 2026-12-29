import { useState } from "react";
import type { AppState, NetworkSummary, RouterCertificate } from "../../../../shared/types.ts";
import { readRouterCertificate, removeRouterLogin, saveRouterLogin } from "../../api.ts";
import { Button, ErrorText, cx, muted, rule, strong } from "../ui.tsx";

/** Asked before a password is sent, as a browser would */
function TrustCertificate({ certificate: c, onTrust, onCancel }: { certificate: RouterCertificate; onTrust: () => void; onCancel: () => void }) {
  const changed = c.known === "changed";
  const rows = [
    ["Name", c.name],
    ["Issued by", c.issuer],
    ["Expires", c.expires && new Date(c.expires).toLocaleDateString(undefined, { dateStyle: "long" })],
    ["SHA-256 fingerprint", c.fingerprint],
  ];
  return (
    <div role="alertdialog" aria-labelledby="certificate-title" aria-describedby="certificate-detail" className="space-y-4">
      <p id="certificate-title" className="font-medium text-amber-700 dark:text-amber-400">
        {changed ? "This isn’t the certificate you trusted before" : "This router’s certificate can’t be verified"}
      </p>
      <p id="certificate-detail">
        {changed
          ? "That’s normal after the router is reset or updated. If neither has happened, another device could be posing as it, so cancel and check the router first."
          : "Most home routers make their own, so this is normal. It also means the app can’t prove this is really your router. Only continue on your own network."}{" "}
        Your password hasn’t been sent.
      </p>
      <dl className="space-y-2">
        {rows.map(([label, value]) => (
          <div key={label}>
            <dt className={cx("text-sm", muted)}>{label}</dt>
            <dd className={cx("break-all", strong)}>{value ?? "Not given"}</dd>
          </div>
        ))}
      </dl>
      <div className="flex flex-wrap gap-3">
        <Button autoFocus onClick={onCancel}>
          Cancel
        </Button>
        <Button variant="primary" onClick={onTrust}>
          Trust this router and sign in
        </Button>
      </div>
      <p className={cx("text-sm", muted)}>If you agree, the app only ever sends the password to a router with this certificate.</p>
    </div>
  );
}

/** For a router that only shares its device list after signing in */
export function RouterSignIn({ network: n, state }: { network: NetworkSummary; state: AppState }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [certificate, setCertificate] = useState<RouterCertificate | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const { saved, problem } = n.routerSignIn!;
  const connected = state.connection === "known" && n.id === state.currentNetworkId;
  const act = (p: Promise<unknown>) => {
    setErr(null);
    setBusy(true);
    p.catch((e: Error) => {
      setErr(e.message);
      setPassword("");
    }).finally(() => setBusy(false));
  };
  const signIn = async (fingerprint: string) => {
    setCertificate(null);
    await saveRouterLogin(n.id, username, password, fingerprint);
    setPassword("");
  };
  /** The password stays in this page until the person has agreed to the certificate */
  const check = async () => {
    const c = await readRouterCertificate(n.id);
    if (c.verified || c.known === "same") await signIn(c.fingerprint);
    else setCertificate(c);
  };
  const input = cx("mt-1 block w-full rounded-lg border bg-transparent px-3 py-1.5", rule, strong);
  return (
    <section aria-label={`Sign in to the router on ${n.name}`} className={cx("space-y-4 rounded-lg border p-4", rule)}>
      <h3 className={cx("font-medium", strong)}>
        Router sign-in: {n.name} ({n.routerModel})
      </h3>
      {saved && !problem && <p>Signed in. Scans read each device’s signal from the router, then sign out.</p>}
      {saved && problem && <p className="text-amber-700 dark:text-amber-400">{problem} Until then, scans use estimates.</p>}
      {!saved && <p>This router only shares each device’s signal after signing in. This is optional: without it, scans use estimates.</p>}
      {(!saved || problem) &&
        (!state.canSaveLogins ? (
          <p className={muted}>Signing in is only available in the Mac app, which can keep the password safe.</p>
        ) : !connected ? (
          <p className={muted}>Connect to this network to sign in.</p>
        ) : certificate ? (
          <TrustCertificate
            certificate={certificate}
            onTrust={() => act(signIn(certificate.fingerprint))}
            onCancel={() => {
              setCertificate(null);
              setPassword("");
            }}
          />
        ) : (
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              act(check());
            }}
          >
            <div className="grid gap-4 sm:grid-cols-2">
              <label>
                Router username
                <input value={username} onChange={(e) => setUsername(e.target.value)} maxLength={64} autoComplete="off" autoCapitalize="none" spellCheck={false} className={input} />
              </label>
              <label>
                Router password
                <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} maxLength={128} autoComplete="off" className={input} />
              </label>
            </div>
            <Button variant="primary" type="submit" disabled={busy || state.scanning || !username || !password}>
              {busy ? "Signing in…" : state.scanning ? "Wait for the scan to finish" : "Sign in and save"}
            </Button>
            <p className={cx("text-sm", muted)}>
              Use the username and password for the router’s own page, not your Wi-Fi password. They’re encrypted with a key in your Mac’s Keychain, and
              only sent to this router, over its secure address. That login can change the router’s settings, but Wi-Fi Detective only reads the device
              list.
            </p>
          </form>
        ))}
      {saved && (
        <Button disabled={busy} onClick={() => act(removeRouterLogin(n.id))}>
          Remove saved password
        </Button>
      )}
      {err && <ErrorText>{err}</ErrorText>}
    </section>
  );
}
