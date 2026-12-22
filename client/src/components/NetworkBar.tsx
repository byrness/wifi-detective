import type { NetworkSummary } from "../../../shared/types.ts";
import { goTo } from "../views.ts";
import { cx, linkCls, muted, rule, strong } from "./ui.tsx";

/** Which network's results are showing. Only one network, and nothing to choose between, just shows its name. */
export function NetworkBar({
  networks,
  current,
  shown,
  onShow,
}: {
  networks: NetworkSummary[];
  current: string | null;
  shown: string;
  onShow: (id: string) => void;
}) {
  const elsewhere = shown !== current;
  const connectedName = networks.find((n) => n.id === current)?.name;
  return (
    <div className={cx("mb-8 border-b pb-4", rule)}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <label htmlFor="network" className={muted}>
          Network
        </label>
        {networks.length > 1 ? (
          <select
            id="network"
            value={shown}
            onChange={(e) => onShow(e.target.value)}
            className={cx("max-w-full rounded-lg border bg-white py-1.5 pr-8 pl-3 font-medium dark:bg-slate-900", rule, strong)}
          >
            {networks.map((n) => (
              <option key={n.id} value={n.id}>
                {n.name}
                {n.id === current ? " (connected)" : ""}
              </option>
            ))}
          </select>
        ) : (
          <span id="network" className={cx("font-medium", strong)}>
            {networks[0]?.name}
          </span>
        )}
        <a href="#settings" onClick={() => goTo("settings")} className={cx("text-sm", linkCls)}>
          Rename
        </a>
      </div>
      {elsewhere && (
        <p role="status" className="mt-3 rounded-lg bg-amber-50 px-4 py-3 leading-6 text-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
          You’re looking at an earlier scan of a network this Mac isn’t on now. Scans can only check the network you’re connected to
          {connectedName ? `, ${connectedName}` : ""}.{" "}
          {current && (
            <button type="button" className={cx("font-medium underline")} onClick={() => onShow(current)}>
              Show {connectedName ?? "the connected network"}
            </button>
          )}
        </p>
      )}
    </div>
  );
}
