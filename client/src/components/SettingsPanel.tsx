import { useState, type ReactNode } from "react";
import { PRESENCE_NOTIFY } from "../../../shared/types.ts";
import type { AppState, AutoScanHours, GoneMinutes, NetworkSummary, PresenceMinutes, PresenceNotify, PresenceSettings, RouterCertificate, SignalMinutes, TrustScope, UsageMinutes } from "../../../shared/types.ts";
import { readRouterCertificate, removeRouterLogin, renameNetwork, requestWifiAccess, saveRouterLogin, setAutoScan, setPresence, updateSettings } from "../api.ts";
import { NOTIFY_LABEL, timeAgo } from "../format.ts";
import { DeleteScans } from "./DeleteScans.tsx";
import { SectionLinks } from "./Sidebar.tsx";
import { UpdateSetting } from "./Updates.tsx";
import { Button, ErrorText, Section, Switch, cx, linkCls, muted, rule, strong } from "./ui.tsx";

export function SettingsPanel({ state, busy, onForgot }: { state: AppState; busy: boolean; onForgot: (id: string) => void }) {
  return (
    <div className="space-y-14">
      <SectionLinks view="settings" />

      <Section id="networks" title="Networks">
        <p className="mb-6 max-w-2xl leading-7">
          Each network keeps its own scans, history and findings. A network is its router and address range: scans from them always go to it,
          whatever you call it and whichever Wi-Fi name or band your Mac joined. It’s named after the router, or its Wi-Fi name, until you give
          it a name of your own.
        </p>
        <ul className={cx("divide-y border-y", rule, "divide-slate-200 dark:divide-slate-800")}>
          {state.networks.map((n) => (
            <NetworkRow key={n.id} network={n} connected={n.id === state.currentNetworkId} onForgot={onForgot} />
          ))}
        </ul>
      </Section>
      <AutoScanSetting state={state} />
      <PresenceSetting state={state} />
      <SignalSetting minutes={state.settings.signalMinutes} desktop={!!state.desktop} />
      <UsageSetting minutes={state.settings.usageMinutes} desktop={!!state.desktop} />
      <RouterSetting state={state} />
      <TrustSetting scope={state.settings.trustScope} />
      <WifiNameSetting state={state} />
      {state.desktop?.update && <UpdateSetting update={state.desktop.update} state={state} busy={busy} />}
    </div>
  );
}

function NetworkRow({ network: n, connected, onForgot }: { network: NetworkSummary; connected: boolean; onForgot: (id: string) => void }) {
  const [mode, setMode] = useState<"view" | "rename">("view");
  const [name, setName] = useState(n.name);
  const [err, setErr] = useState<string | null>(null);
  const act = (p: Promise<unknown>, after?: () => void) => {
    setErr(null);
    p.then(() => {
      setMode("view");
      after?.();
    }).catch((e: Error) => setErr(e.message));
  };
  const router = [n.routerName, n.routerMac && <span className="font-mono text-[13px]">{n.routerMac}</span>].filter(Boolean);
  const details = (
    <dl className={cx("mt-1 grid grid-cols-[auto_1fr] gap-x-3 text-sm", muted)}>
      <dt>Router</dt>
      <dd>
        {router.length ? router.map((r, i) => <span key={i}>{i > 0 && " · "}{r}</span>) : "Unknown"}
        {n.cidr !== "unknown" && ` · ${n.cidr}`}
      </dd>
      {n.wifiNames.length > 0 && (
        <>
          <dt>Wi-Fi</dt>
          <dd>{n.wifiNames.join(", ")}</dd>
        </>
      )}
      <dt>Scans</dt>
      <dd>
        {n.scanCount}, last {timeAgo(n.lastSeen)}
      </dd>
    </dl>
  );

  return (
    <li className="py-4">
      {mode === "rename" ? (
        <form
          className="flex flex-wrap items-center gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            act(renameNetwork(n.id, name));
          }}
        >
          <label className="sr-only" htmlFor={`name-${n.id}`}>
            Network name
          </label>
          <input
            id={`name-${n.id}`}
            autoFocus
            maxLength={64}
            value={name}
            onChange={(e) => setName(e.target.value)}
            className={cx("min-w-0 flex-1 rounded-lg border bg-transparent px-3 py-1.5", rule, strong)}
          />
          <Button variant="primary" type="submit" disabled={!name.trim()}>
            Save
          </Button>
          <Button
            onClick={() => {
              setName(n.name);
              setMode("view");
            }}
          >
            Cancel
          </Button>
          {n.nameSource === "user" && <Button onClick={() => act(renameNetwork(n.id, null))}>Use automatic name</Button>}
          <p className={cx("w-full text-sm", muted)}>
            Renaming doesn’t change which network this is. Scans from this router and address range still go here.
          </p>
        </form>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
          <div className="min-w-0">
            <p className={cx("font-medium", strong)}>
              {n.name}
              {connected && <span className="ml-2 text-sm font-normal text-sky-700 dark:text-sky-400">Connected</span>}
            </p>
            {details}
          </div>
          {mode === "view" && (
            <div className="flex flex-wrap items-start justify-end gap-2 has-[[role=alert]]:w-full">
              <Button onClick={() => setMode("rename")}>Rename</Button>
              <DeleteScans network={n} onDeleted={onForgot} />
            </div>
          )}
        </div>
      )}
      {err && <ErrorText>{err}</ErrorText>}
    </li>
  );
}

const EVERY: [AutoScanHours, string][] = [
  [0, "Off"],
  [1, "Every hour"],
  [6, "Every 6 hours"],
  [24, "Every day"],
];

function AutoScanSetting({ state }: { state: AppState }) {
  const [err, setErr] = useState<string | null>(null);
  const save = (p: Promise<unknown>) => {
    setErr(null);
    p.catch((e: Error) => setErr(e.message));
  };
  const { desktop, settings } = state;
  const on = state.networks.some((n) => n.autoScanHours > 0);
  return (
    <Section id="auto-scan" title="Automatic scans">
      <div className="max-w-2xl space-y-5 leading-7">
        <p>
          Scans a network on its own while your Mac is awake and connected to it. It’s set for each network, so your Mac never scans one you
          haven’t chosen. Only turn it on for networks you own or may test.
        </p>
        <ul className={cx("divide-y border-y", rule, "divide-slate-200 dark:divide-slate-800")}>
          {state.networks.map((n) => (
            <li key={n.id} className="py-3">
              <label className="flex items-center justify-between gap-4">
                <span className={cx("min-w-0 truncate font-medium", strong)}>{n.name}</span>
                <select
                  value={n.autoScanHours}
                  onChange={(e) => save(setAutoScan(n.id, Number(e.target.value) as AutoScanHours))}
                  className={cx("shrink-0 rounded-lg border bg-white py-1.5 pr-8 pl-3 dark:bg-slate-900", rule, strong)}
                >
                  {EVERY.map(([hours, label]) => (
                    <option key={hours} value={hours}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
            </li>
          ))}
        </ul>
        {desktop ? (
          <>
            <Switch
              label="Keep running in the menu bar"
              hint="Closing the window leaves Wi-Fi Detective in the menu bar, so automatic scans and other checks carry on. To start it when you log in, add it in System Settings › General › Login Items."
              on={settings.menuBar}
              onChange={(menuBar) => save(updateSettings({ menuBar }))}
            />
            {on && !settings.menuBar && (
              <p className="text-amber-700 dark:text-amber-400">Without this, automatic scans stop when you close the window.</p>
            )}
            <Switch
              label="Show notifications"
              hint="Says when a scan finds a new device or a new issue of medium severity or worse, and when devices join or leave if you turn that on below. macOS asks for permission the first time."
              on={settings.notifications}
              onChange={(notifications) => save(updateSettings({ notifications }))}
            />
            {settings.notifications && desktop.notificationProblem && (
              <p className="text-amber-700 dark:text-amber-400">{desktop.notificationProblem}</p>
            )}
          </>
        ) : (
          <p className={muted}>In the browser, automatic scans run while the server is running. Notifications are only in the Mac app.</p>
        )}
        {err && <ErrorText>{err}</ErrorText>}
      </div>
    </Section>
  );
}

const PRESENCE_EVERY: [PresenceMinutes, string][] = [
  [0, "Off"],
  [1, "Every minute"],
  [2, "Every 2 minutes"],
  [5, "Every 5 minutes"],
];
const GONE_AFTER: [GoneMinutes, string][] = [
  [15, "15 minutes"],
  [30, "30 minutes"],
  [60, "An hour"],
];

function PresenceSetting({ state }: { state: AppState }) {
  const [err, setErr] = useState<string | null>(null);
  const { desktop, settings } = state;
  const change = (n: NetworkSummary, patch: Partial<PresenceSettings>) => {
    setErr(null);
    setPresence(n.id, patch).catch((e: Error) => setErr(e.message));
  };
  const alerting = state.networks.some((n) => n.presence.minutes > 0 && n.presence.notify !== "off");
  return (
    <Section id="presence" title="Who’s here">
      <div className="max-w-2xl space-y-5 leading-7">
        <p>
          Checks which devices are on a network every few minutes, and lists each one’s visits in its timeline. A check sends a ping to every address,
          without looking at ports, while your Mac is awake and {desktop ? "Wi-Fi Detective is open or in the menu bar" : "the server is running"}. Only turn it
          on for networks you own or may test.
        </p>
        <ul className={cx("divide-y border-y", rule, "divide-slate-200 dark:divide-slate-800")}>
          {state.networks.map((n) => (
            <li key={n.id} className="space-y-3 py-4">
              <p className={cx("truncate font-medium", strong)}>{n.name}</p>
              <Choice label="Check who’s here" value={n.presence.minutes} options={PRESENCE_EVERY} onChange={(minutes) => change(n, { minutes })} />
              {desktop && (
                <Choice
                  label="Notify me when a device I haven’t trusted"
                  value={n.presence.notify}
                  options={PRESENCE_NOTIFY.map((v): [PresenceNotify, string] => [v, NOTIFY_LABEL[v]])}
                  onChange={(notify) => change(n, { notify })}
                />
              )}
              {n.presence.minutes > 0 && (
                <Choice label="Count a device as gone after" value={n.presence.goneMinutes} options={GONE_AFTER} onChange={(goneMinutes) => change(n, { goneMinutes })} />
              )}
              {desktop && !n.presence.minutes && n.presence.notify !== "off" && (
                <p className="text-amber-700 dark:text-amber-400">Alerts are paused while checks are off.</p>
              )}
            </li>
          ))}
        </ul>
        {alerting && !settings.notifications && <p className="text-amber-700 dark:text-amber-400">Notifications are off under Automatic scans, so no alerts are shown.</p>}
        {alerting && settings.notifications && desktop?.notificationProblem && <p className="text-amber-700 dark:text-amber-400">{desktop.notificationProblem}</p>}
        <p className={muted}>
          {desktop && "You can choose differently for one device in its own panel. "}
          Phones that sleep for a long time can look as if they left. Phones can also change their private address, and then look like a new device.
        </p>
        {err && <ErrorText>{err}</ErrorText>}
      </div>
    </Section>
  );
}

function Choice<T extends string | number>({ label, value, options, onChange }: { label: string; value: T; options: [T, string][]; onChange: (value: T) => void }) {
  return (
    <label className="flex items-center justify-between gap-4">
      <span className="min-w-0">{label}</span>
      <select
        value={value}
        onChange={(e) => onChange(options.find(([v]) => String(v) === e.target.value)![0])}
        className={cx("shrink-0 rounded-lg border bg-white py-1.5 pr-8 pl-3 dark:bg-slate-900", rule, strong)}
      >
        {options.map(([v, text]) => (
          <option key={v} value={v}>
            {text}
          </option>
        ))}
      </select>
    </label>
  );
}

/** A reading taken on a timer, and how often */
function ReadingSetting<T extends number>({
  id,
  title,
  label,
  every,
  minutes,
  onChange,
  children,
}: {
  id: string;
  title: string;
  label: string;
  every: [T, string][];
  minutes: T;
  onChange: (minutes: T) => Promise<unknown>;
  children: ReactNode;
}) {
  const [err, setErr] = useState<string | null>(null);
  return (
    <Section id={id} title={title}>
      <div className="max-w-2xl space-y-5 leading-7">
        <p>{children}</p>
        <label className={cx("flex items-center justify-between gap-4 border-y py-3", rule)}>
          <span className={cx("font-medium", strong)}>{label}</span>
          <select
            value={minutes}
            onChange={(e) => {
              setErr(null);
              onChange(Number(e.target.value) as T).catch((e: Error) => setErr(e.message));
            }}
            className={cx("shrink-0 rounded-lg border bg-white py-1.5 pr-8 pl-3 dark:bg-slate-900", rule, strong)}
          >
            {every.map(([value, text]) => (
              <option key={value} value={value}>
                {text}
              </option>
            ))}
          </select>
        </label>
        {err && <ErrorText>{err}</ErrorText>}
      </div>
    </Section>
  );
}

const SIGNAL_EVERY: [SignalMinutes, string][] = [
  [0, "Off"],
  [1, "Every minute"],
  [5, "Every 5 minutes"],
  [15, "Every 15 minutes"],
];

function SignalSetting({ minutes, desktop }: { minutes: SignalMinutes; desktop: boolean }) {
  return (
    <ReadingSetting
      id="signal-checks"
      title="Wi-Fi signal checks"
      label="Check the signal"
      every={SIGNAL_EVERY}
      minutes={minutes}
      onChange={(signalMinutes) => updateSettings({ signalMinutes })}
    >
      Notes how strong your Mac’s Wi-Fi signal is, for the chart on the{" "}
      <a href="#health" className={linkCls}>
        Health
      </a>{" "}
      page. A check only reads a number macOS already has, so it sends nothing over the network and uses very little battery. Checks happen on networks you’ve
      scanned, while your Mac is awake and {desktop ? "Wi-Fi Detective is open or in the menu bar" : "the server is running"}.
    </ReadingSetting>
  );
}

const USAGE_EVERY: [UsageMinutes, string][] = [
  [0, "Off"],
  [15, "Every 15 minutes"],
  [30, "Every 30 minutes"],
  [60, "Every hour"],
  [360, "Every 6 hours"],
  [1440, "Every day"],
];

function UsageSetting({ minutes, desktop }: { minutes: UsageMinutes; desktop: boolean }) {
  return (
    <ReadingSetting
      id="data-usage-checks"
      title="Data usage"
      label="Read data usage"
      every={USAGE_EVERY}
      minutes={minutes}
      onChange={(usageMinutes) => updateSettings({ usageMinutes })}
    >
      Notes how much data your whole home has downloaded and uploaded, for a chart on the{" "}
      <a href="#health" className={linkCls}>
        Health
      </a>{" "}
      page. It works when your router, or one it plugs into, counts this and shares it without a password, which the AT&amp;T BGW320 does. Only the totals are
      read, not which device or site used them. Readings happen on networks you’ve scanned, while your Mac is awake and{" "}
      {desktop ? "Wi-Fi Detective is open or in the menu bar" : "the server is running"}. More frequent ones show more exactly when data was used.
    </ReadingSetting>
  );
}

/** Only shown once a scan has found a router this works with */
function RouterSetting({ state }: { state: AppState }) {
  const [err, setErr] = useState<string | null>(null);
  const known = state.networks.filter((n) => n.routerModel);
  if (!known.length) return null;
  return (
    <Section id="router-details" title="Router details">
      <div className="max-w-2xl space-y-5 leading-7">
        <p>
          Scans can show which devices may have a poor connection on {known.map((n) => `${n.name} (${n.routerModel})`).join(" and ")}. If the router
          shares each device’s signal, that’s used. Otherwise it’s estimated from how reliably each device replies to this Mac. Nothing on the
          router is changed, and the results stay on this Mac.
        </p>
        <Switch
          label="Check device connections during scans"
          hint="Shows each device’s signal, or an estimate, on the Devices and Health pages, from the next scan."
          on={state.settings.routerDetails}
          onChange={(routerDetails) => {
            setErr(null);
            updateSettings({ routerDetails }).catch((e: Error) => setErr(e.message));
          }}
        />
        {err && <ErrorText>{err}</ErrorText>}
        {state.settings.routerDetails && known.map((n) => n.routerSignIn && <RouterSignIn key={n.id} network={n} state={state} />)}
      </div>
    </Section>
  );
}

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
function RouterSignIn({ network: n, state }: { network: NetworkSummary; state: AppState }) {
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

const TRUST: [TrustScope, string, string][] = [
  ["shared", "The same on every network", "Trust a device or name it once, and it applies wherever you see it."],
  ["network", "Separate for each network", "Useful when a network is shared with other people. Each network starts with your current choices."],
];

function TrustSetting({ scope }: { scope: TrustScope }) {
  const [err, setErr] = useState<string | null>(null);
  return (
    <Section id="trust" title="Trusted devices and nicknames">
      <fieldset className="max-w-2xl space-y-3">
        <legend className="sr-only">Where trust and nicknames apply</legend>
        {TRUST.map(([value, label, hint]) => (
          <label key={value} className={cx("flex cursor-pointer gap-3 rounded-lg border p-4", value === scope ? "border-sky-500" : rule)}>
            <input
              type="radio"
              name="trust"
              className="mt-1 accent-sky-600"
              checked={value === scope}
              onChange={() => {
                setErr(null);
                updateSettings({ trustScope: value }).catch((e: Error) => setErr(e.message));
              }}
            />
            <span>
              <span className={cx("block font-medium", strong)}>{label}</span>
              <span className={muted}>{hint}</span>
            </span>
          </label>
        ))}
      </fieldset>
      {scope === "network" && (
        <p className={cx("mt-3 max-w-2xl text-sm", muted)}>Switching back keeps the most recent choice you made for each device.</p>
      )}
      {err && <ErrorText>{err}</ErrorText>}
    </Section>
  );
}

const ACCESS_TEXT = {
  allowed: "macOS allows it. New scans record the Wi-Fi name.",
  denied:
    "macOS isn’t allowing it, so networks are told apart by their router. To change that, open System Settings › Privacy & Security › Location Services and turn on Wi-Fi Detective.",
  restricted: "Location access is restricted on this Mac, so networks are told apart by their router.",
  "not-asked": "macOS hasn’t been asked yet, so networks are told apart by their router.",
};

function WifiNameSetting({ state }: { state: AppState }) {
  const { available, access } = state.wifiName;
  const on = state.settings.wifiNames;
  const [asking, setAsking] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const ask = () => {
    setAsking(true);
    return requestWifiAccess()
      .catch((e: Error) => setErr(e.message))
      .finally(() => setAsking(false));
  };
  const toggle = () => {
    setErr(null);
    updateSettings({ wifiNames: !on })
      .then(() => (!on && access !== "allowed" ? ask() : undefined))
      .catch((e: Error) => setErr(e.message));
  };

  return (
    <Section id="wifi-names" title="Wi-Fi network names">
      <div className="max-w-2xl space-y-4 leading-7">
        <p>
          Turned on, scans record the Wi-Fi name and show it with the network, and new networks are named after it. It’s only a label: networks
          are still told apart by their router and address range, so a router’s 2.4 GHz and 5 GHz names stay one network.
        </p>
        <div className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 dark:border-amber-500/40 dark:bg-amber-950/30">
          <p className={cx("font-medium", strong)}>This needs Location access</p>
          <p>
            macOS only shares the Wi-Fi name with apps it allows to use Location Services, so it will ask you. Wi-Fi Detective only reads the
            network’s name, never where you are.
          </p>
        </div>
        {!available ? (
          <p className={muted}>Only available in the Mac app. In the browser, networks are told apart by their router.</p>
        ) : (
          <>
            <label className="flex cursor-pointer items-center gap-3">
              <input type="checkbox" role="switch" className="size-4 accent-sky-600" checked={on} disabled={asking} onChange={toggle} />
              <span className={cx("font-medium", strong)}>Use Wi-Fi names</span>
            </label>
            {asking && <p role="status">Waiting for your answer to macOS…</p>}
            {on && !asking && access && (
              <div className="flex flex-wrap items-center gap-3">
                <p className={access === "allowed" ? muted : "text-amber-700 dark:text-amber-400"}>{ACCESS_TEXT[access]}</p>
                {access === "not-asked" && <Button onClick={ask}>Ask macOS</Button>}
              </div>
            )}
          </>
        )}
        {err && <ErrorText>{err}</ErrorText>}
      </div>
    </Section>
  );
}
