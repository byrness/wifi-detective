import { useState } from "react";
import type { TrustScope } from "../../../../shared/types.ts";
import { updateSettings } from "../../api.ts";
import { ErrorText, Section, cx, muted, rule, strong } from "../ui.tsx";

const TRUST: [TrustScope, string, string][] = [
  ["shared", "The same on every network", "Trust a device or name it once, and it applies wherever you see it."],
  ["network", "Separate for each network", "Useful when a network is shared with other people. Each network starts with your current choices."],
];

export function TrustSetting({ scope }: { scope: TrustScope }) {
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
