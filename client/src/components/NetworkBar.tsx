import type { ConnectionStatus, NetworkSummary } from "../../../shared/types.ts";
import { goTo } from "../views.ts";
import { cx, linkCls, muted, rule, strong } from "./ui.tsx";

const NOT_SAVED: Partial<Record<ConnectionStatus, string>> = {
  new: "Connected network (not scanned yet)",
  offline: "Not connected",
  vpn: "Hidden by a VPN",
  checking: "Checking…",
};

/** Which network's results are showing, and which one this Mac is on. */
export function NetworkBar({
  networks,
  current,
  connection,
  shown,
  onShow,
}: {
  networks: NetworkSummary[];
  /** The saved network this Mac is on, if any */
  current: string | null;
  connection: ConnectionStatus;
  /** The network being shown, or null for the one this Mac is on */
  shown: string | null;
  onShow: (id: string | null) => void;
}) {
  const elsewhere = shown !== current;
  const connectedName = networks.find((n) => n.id === current)?.name;
  const label = (n: NetworkSummary) => `${n.name}${n.id === current ? " (connected)" : ""}`;
  return (
    <div className={cx("mb-8 border-b pb-4", rule)}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <label htmlFor="network" className={muted}>
          Network
        </label>
        {networks.length > 1 || !current ? (
          <select
            id="network"
            value={shown ?? ""}
            onChange={(e) => onShow(e.target.value || null)}
            className={cx("max-w-full rounded-lg border bg-white py-1.5 pr-8 pl-3 font-medium dark:bg-slate-900", rule, strong)}
          >
            {!current && <option value="">{NOT_SAVED[connection] ?? "Connected network"}</option>}
            {networks.map((n) => (
              <option key={n.id} value={n.id}>
                {label(n)}
              </option>
            ))}
          </select>
        ) : (
          <span id="network" className={cx("font-medium", strong)}>
            {label(networks[0]!)}
          </span>
        )}
        {shown && (
          <a href="#settings" onClick={() => goTo("settings")} className={cx("text-sm", linkCls)}>
            Rename
          </a>
        )}
      </div>
      {elsewhere && shown && (
        <p role="status" className="mt-3 rounded-lg bg-amber-50 px-4 py-3 leading-6 text-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
          {connection === "offline"
            ? "You’re looking at an earlier scan. This Mac isn’t connected to a network now."
            : connection === "vpn"
              ? "You’re looking at an earlier scan. A VPN is carrying this Mac’s traffic, so turn it off to scan."
              : `You’re looking at an earlier scan of a network this Mac isn’t on now. Scans can only check the network you’re connected to${
                connectedName ? `, ${connectedName}` : ", which hasn’t been scanned yet"
              }.`}{" "}
          {connection !== "offline" && connection !== "vpn" && (
            <button type="button" className="font-medium underline" onClick={() => onShow(null)}>
              Show {connectedName ?? "the connected network"}
            </button>
          )}
        </p>
      )}
    </div>
  );
}
