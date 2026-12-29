import type { SignalMinutes, UsageMinutes } from "../../../../shared/types.ts";
import { updateSettings } from "../../api.ts";
import { ChoiceSetting } from "./ChoiceSetting.tsx";
import { linkCls } from "../ui.tsx";

const SIGNAL_EVERY: [SignalMinutes, string][] = [
  [0, "Off"],
  [1, "Every minute"],
  [5, "Every 5 minutes"],
  [15, "Every 15 minutes"],
];

export function SignalSetting({ minutes, desktop }: { minutes: SignalMinutes; desktop: boolean }) {
  return (
    <ChoiceSetting
      id="signal-checks"
      title="Wi-Fi signal checks"
      label="Check the signal"
      options={SIGNAL_EVERY}
      value={minutes}
      onChange={(signalMinutes) => updateSettings({ signalMinutes })}
    >
      Notes how strong your Mac’s Wi-Fi signal is, for the chart on the{" "}
      <a href="#health" className={linkCls}>
        Health
      </a>{" "}
      page. A check only reads a number macOS already has, so it sends nothing over the network and uses very little battery. Checks happen on networks you’ve
      scanned, while your Mac is awake and {desktop ? "Wi-Fi Detective is open or in the menu bar" : "the server is running"}.
    </ChoiceSetting>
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

export function UsageSetting({ minutes, desktop }: { minutes: UsageMinutes; desktop: boolean }) {
  return (
    <ChoiceSetting
      id="data-usage-checks"
      title="Data usage"
      label="Read data usage"
      options={USAGE_EVERY}
      value={minutes}
      onChange={(usageMinutes) => updateSettings({ usageMinutes })}
    >
      Notes how much data your whole home has downloaded and uploaded, for a chart on the{" "}
      <a href="#health" className={linkCls}>
        Health
      </a>{" "}
      page. It works when your router, or one it plugs into, counts this and shares it without a password, which the AT&amp;T BGW320 does. Only the totals are
      read, not which device or site used them. Readings happen on networks you’ve scanned, while your Mac is awake and{" "}
      {desktop ? "Wi-Fi Detective is open or in the menu bar" : "the server is running"}. More frequent ones show more exactly when data was used.
    </ChoiceSetting>
  );
}
