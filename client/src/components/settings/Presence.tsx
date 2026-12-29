import { useState } from "react";
import { PRESENCE_NOTIFY } from "../../../../shared/types.ts";
import type { AppState, GoneMinutes, NetworkSummary, PresenceMinutes, PresenceNotify, PresenceSettings } from "../../../../shared/types.ts";
import { setPresence } from "../../api.ts";
import { NOTIFY_LABEL } from "../../format.ts";
import { Choice } from "./Choice.tsx";
import { ErrorText, Section, cx, muted, rule, strong } from "../ui.tsx";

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

export function PresenceSetting({ state }: { state: AppState }) {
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
