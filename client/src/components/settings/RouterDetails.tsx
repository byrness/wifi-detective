import { useState } from "react";
import type { AppState } from "../../../../shared/types.ts";
import { updateSettings } from "../../api.ts";
import { RouterSignIn } from "./RouterSignIn.tsx";
import { ErrorText, Section, Switch } from "../ui.tsx";

/** Only shown once a scan has found a router this works with */
export function RouterSetting({ state }: { state: AppState }) {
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
