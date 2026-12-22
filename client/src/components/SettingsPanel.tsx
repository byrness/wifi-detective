import { useState } from "react";
import type { AppState, NetworkSummary, TrustScope } from "../../../shared/types.ts";
import { forgetNetwork, renameNetwork, requestWifiAccess, updateSettings } from "../api.ts";
import { timeAgo } from "../format.ts";
import { Button, ErrorText, Section, cx, muted, rule, strong } from "./ui.tsx";

export function SettingsPanel({ state, onForgot }: { state: AppState; onForgot: (id: string) => void }) {
  return (
    <div className="space-y-14">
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
      <TrustSetting scope={state.settings.trustScope} />
      <WifiNameSetting state={state} />
    </div>
  );
}

function NetworkRow({ network: n, connected, onForgot }: { network: NetworkSummary; connected: boolean; onForgot: (id: string) => void }) {
  const [mode, setMode] = useState<"view" | "rename" | "forget">("view");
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
            <div className="flex gap-2">
              <Button onClick={() => setMode("rename")}>Rename</Button>
              <Button onClick={() => setMode("forget")}>Forget</Button>
            </div>
          )}
        </div>
      )}
      {mode === "forget" && (
        <div role="alert" className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-lg bg-red-50 px-4 py-3 dark:bg-red-950/40">
          <p className="text-red-800 dark:text-red-300">
            Delete all {n.scanCount} {n.scanCount === 1 ? "scan" : "scans"} of {n.name}? This can’t be undone.
            {connected && " Its next scan starts it again."}
          </p>
          <div className="flex gap-2">
            <Button className="bg-red-600! text-white! hover:bg-red-500!" onClick={() => act(forgetNetwork(n.id), () => onForgot(n.id))}>
              Forget network
            </Button>
            <Button onClick={() => setMode("view")}>Cancel</Button>
          </div>
        </div>
      )}
      {err && <ErrorText>{err}</ErrorText>}
    </li>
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
            network’s name, never where you are. Because the app isn’t signed by a registered Apple developer, macOS may ask again after an
            update.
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
