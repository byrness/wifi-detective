import { useState } from "react";
import type { AppState, NetworkSummary } from "../../../../shared/types.ts";
import { renameNetwork } from "../../api.ts";
import { timeAgo } from "../../format.ts";
import { DeleteScans } from "../DeleteScans.tsx";
import { Button, ErrorText, Section, cx, muted, rule, strong } from "../ui.tsx";

export function Networks({ state, onForgot }: { state: AppState; onForgot: (id: string) => void }) {
  return (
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
