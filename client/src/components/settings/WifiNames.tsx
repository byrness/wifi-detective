import { useState } from "react";
import type { AppState } from "../../../../shared/types.ts";
import { requestWifiAccess, updateSettings } from "../../api.ts";
import { Button, ErrorText, Section, cx, muted, strong } from "../ui.tsx";

const ACCESS_TEXT = {
  allowed: "macOS allows it. New scans record the Wi-Fi name.",
  denied:
    "macOS isn’t allowing it, so networks are told apart by their router. To change that, open System Settings › Privacy & Security › Location Services and turn on Wi-Fi Detective.",
  restricted: "Location access is restricted on this Mac, so networks are told apart by their router.",
  "not-asked": "macOS hasn’t been asked yet, so networks are told apart by their router.",
};

export function WifiNameSetting({ state }: { state: AppState }) {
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
