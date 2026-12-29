import { cx, rule, strong } from "../ui.tsx";

/** One choice from a list, with its label beside it */
export function Choice<T extends string | number>({
  label,
  strongLabel = false,
  value,
  options,
  onChange,
}: {
  label: string;
  /** For a label that stands on its own, such as a network's name */
  strongLabel?: boolean;
  value: T;
  options: [T, string][];
  onChange: (value: T) => void;
}) {
  return (
    <label className="flex items-center justify-between gap-4">
      <span className={cx("min-w-0", strongLabel && cx("truncate font-medium", strong))}>{label}</span>
      <select
        value={value}
        onChange={(e) => onChange(options.find(([v]) => String(v) === e.target.value)![0])}
        className={cx("shrink-0 rounded-lg border bg-white py-1.5 pr-8 pl-3 dark:bg-slate-900", rule, strong)}
      >
        {options.map(([v, text]) => (
          <option key={v} value={v}>
            {text}
          </option>
        ))}
      </select>
    </label>
  );
}
