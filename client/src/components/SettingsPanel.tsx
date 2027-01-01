import type { AppState } from "../../../shared/types.ts";
import { AutoScanSetting } from "./settings/AutoScan.tsx";
import { ErrorLogSetting } from "./settings/ErrorLog.tsx";
import { Networks } from "./settings/Networks.tsx";
import { PresenceSetting } from "./settings/Presence.tsx";
import { SignalSetting, UsageSetting } from "./settings/Readings.tsx";
import { RouterSetting } from "./settings/RouterDetails.tsx";
import { ScanTimeSetting } from "./settings/ScanTime.tsx";
import { TrustSetting } from "./settings/Trust.tsx";
import { WifiNameSetting } from "./settings/WifiNames.tsx";
import { SectionLinks } from "./Sidebar.tsx";
import { UpdateSetting } from "./Updates.tsx";

/** Each setting is a file in settings/. Their order here matches the menu's, in views.ts. */
export function SettingsPanel({ state, busy, onForgot }: { state: AppState; busy: boolean; onForgot: (id: string) => void }) {
  return (
    <div className="space-y-14">
      <SectionLinks view="settings" />

      <Networks state={state} onForgot={onForgot} />
      <AutoScanSetting state={state} />
      <PresenceSetting state={state} />
      <ScanTimeSetting seconds={state.settings.deviceSeconds} />
      <SignalSetting minutes={state.settings.signalMinutes} desktop={!!state.desktop} />
      <UsageSetting minutes={state.settings.usageMinutes} desktop={!!state.desktop} />
      <RouterSetting state={state} />
      <TrustSetting scope={state.settings.trustScope} />
      <WifiNameSetting state={state} />
      {state.desktop && <ErrorLogSetting megabytes={state.settings.logMegabytes} />}
      {state.desktop?.update && <UpdateSetting update={state.desktop.update} state={state} busy={busy} />}
    </div>
  );
}
