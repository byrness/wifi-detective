import { useState } from "react";
import type { AppState, AutoScanHours } from "../../../../shared/types.ts";
import { setAutoScan, updateSettings } from "../../api.ts";
import { Choice } from "./Choice.tsx";
import { ErrorText, Section, Switch, cx, muted, rule } from "../ui.tsx";

const EVERY: [AutoScanHours, string][] = [
  [0, "Off"],
  [1, "Every hour"],
  [6, "Every 6 hours"],
  [24, "Every day"],
];

export function AutoScanSetting({ state }: { state: AppState }) {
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
              <Choice strongLabel label={n.name} value={n.autoScanHours} options={EVERY} onChange={(hours) => save(setAutoScan(n.id, hours))} />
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
