import { useState, type ReactNode } from "react";
import { Choice } from "./Choice.tsx";
import { ErrorText, Section, cx, rule } from "../ui.tsx";

/** A section with one choice in it, for every network */
export function ChoiceSetting<T extends number>({
  id,
  title,
  label,
  options,
  value,
  onChange,
  children,
}: {
  id: string;
  title: string;
  label: string;
  options: [T, string][];
  value: T;
  onChange: (value: T) => Promise<unknown>;
  children: ReactNode;
}) {
  const [err, setErr] = useState<string | null>(null);
  return (
    <Section id={id} title={title}>
      <div className="max-w-2xl space-y-5 leading-7">
        <p>{children}</p>
        <div className={cx("border-y py-3", rule)}>
          <Choice
            strongLabel
            label={label}
            value={value}
            options={options}
            onChange={(v) => {
              setErr(null);
              onChange(v).catch((e: Error) => setErr(e.message));
            }}
          />
        </div>
        {err && <ErrorText>{err}</ErrorText>}
      </div>
    </Section>
  );
}
