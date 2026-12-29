import { useState, type ReactNode } from "react";
import { Check, Copy } from "lucide-react";
import type { Finding, OpenPort, Severity } from "../../../shared/types.ts";
import { SEVERITY_LABEL, portSoftware, timeAgo } from "../format.ts";
import { useOnPage } from "../views.ts";

export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");

export const strong = "text-slate-900 dark:text-white";
export const muted = "text-slate-500 dark:text-slate-400";
export const rule = "border-slate-200 dark:border-slate-800";
export const linkCls = "font-medium text-sky-700 hover:text-sky-900 dark:text-sky-400 dark:hover:text-sky-300";

/** For an answer about how well something works */
export const TONE = { good: "text-emerald-700 dark:text-emerald-400", bad: "text-amber-700 dark:text-amber-400", unknown: strong };

const BUTTON = {
  primary: "bg-sky-300 text-slate-900 hover:bg-sky-200 active:bg-sky-400",
  secondary:
    "bg-slate-100 text-slate-900 hover:bg-slate-200 active:bg-slate-300 dark:bg-slate-800 dark:text-white dark:hover:bg-slate-700 dark:active:bg-slate-600",
};

export const buttonCls = (variant: keyof typeof BUTTON) =>
  cx(
    "inline-flex shrink-0 items-center justify-center gap-2 rounded-full px-4 py-2 text-sm font-semibold whitespace-nowrap disabled:cursor-not-allowed disabled:opacity-50",
    BUTTON[variant],
  );

export const inputCls =
  "rounded-lg bg-transparent px-3 py-2 text-base text-slate-900 ring-1 ring-slate-300 outline-none focus:ring-2 focus:ring-sky-500 sm:text-sm dark:bg-slate-900 dark:text-white dark:ring-slate-600";

export function Button({
  variant = "secondary",
  className,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: keyof typeof BUTTON }) {
  return (
    <button
      type="button"
      {...props}
      className={cx(buttonCls(variant), className)}
    />
  );
}

export function IconButton({ className, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { "aria-label": string }) {
  return (
    <button
      type="button"
      {...props}
      className={cx(
        "inline-flex size-8 shrink-0 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-white",
        className,
      )}
    />
  );
}

export function Section({
  id,
  title,
  aside,
  children,
}: {
  id: string;
  title: ReactNode;
  aside?: ReactNode;
  children: ReactNode;
}) {
  useOnPage(id);
  return (
    // Stops below the header, and the tabs in a narrow window
    <section aria-labelledby={`${id}-title`} className="scroll-mt-36 lg:scroll-mt-26">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <h2 id={`${id}-title`} tabIndex={-1} className={cx("outline-none font-display text-2xl tracking-tight", strong)}>
          {title}
        </h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

const SEV_TEXT: Record<Severity, string> = {
  critical: "text-red-700 dark:text-red-400",
  high: "text-orange-700 dark:text-orange-400",
  medium: "text-amber-700 dark:text-amber-400",
  low: "text-sky-700 dark:text-sky-400",
  info: "text-slate-500 dark:text-slate-400",
};

export function SeverityLabel({ severity }: { severity: Severity }) {
  return (
    <span className={cx("inline-flex w-20 shrink-0 items-center gap-2 text-sm font-medium", SEV_TEXT[severity])}>
      <span className={cx("size-2 rounded-full bg-current", severity === "info" && "opacity-60")} aria-hidden />
      {SEVERITY_LABEL[severity]}
    </span>
  );
}

/** One finding, written out in full (used in the device panel). */
export function IssueList({ findings, actions }: { findings: Finding[]; actions?: (f: Finding) => ReactNode }) {
  if (!findings.length) return null;
  return (
    <ul className="space-y-6">
      {findings.map((f) => (
        <li key={f.id}>
          <SeverityLabel severity={f.severity} />
          <p className={cx("mt-1 font-medium", strong)}>{f.title}</p>
          <FindingText finding={f} />
          {actions?.(f)}
        </li>
      ))}
    </ul>
  );
}

export function FindingText({ finding: f }: { finding: Finding }) {
  return (
    <div className="mt-1 max-w-2xl space-y-2 leading-6">
      <p className="break-words">{f.detail}</p>
      <p>
        <span className={cx("font-medium", strong)}>What to do: </span>
        {f.recommendation}
      </p>
      {f.changedSinceAccepted && <p className="text-amber-700 dark:text-amber-400">You accepted this before, but it has changed since.</p>}
      {f.from && (
        <p className={muted}>
          Found by a {f.from.scan} scan {timeAgo(f.from.at)}.
        </p>
      )}
    </div>
  );
}

export function Progress({ message, percent, onDark }: { message: string; percent: number; onDark?: boolean }) {
  return (
    <div role="status">
      <div className={cx("mb-2 flex justify-between gap-4", onDark ? "text-slate-300" : "")}>
        <span>{message}</span>
        <span className="tabular-nums">{percent}%</span>
      </div>
      <Bar percent={percent} onDark={onDark} />
    </div>
  );
}

export function Bar({ percent, onDark }: { percent: number; onDark?: boolean }) {
  return (
    <div className={cx("h-1 overflow-hidden rounded-full", onDark ? "bg-slate-700" : "bg-slate-200 dark:bg-slate-700")}>
      <div className="h-full rounded-full bg-sky-400 transition-[width] duration-500" style={{ width: `${percent}%` }} />
    </div>
  );
}

export function Command({ command, wrap }: { command: string; wrap?: boolean }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    await navigator.clipboard.writeText(command);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  return (
    <div className="flex items-start gap-3 rounded-xl bg-slate-900 py-3 pr-2 pl-4 dark:bg-slate-800 dark:ring-1 dark:ring-white/10">
      <code className={cx("min-w-0 flex-1 py-1.5 font-mono text-[13px] leading-5 text-slate-50", wrap && "break-all")}>{command}</code>
      <IconButton onClick={copy} aria-label={copied ? "Copied" : "Copy command"} className="text-slate-400 hover:bg-slate-700 hover:text-white">
        {copied ? <Check size={16} /> : <Copy size={16} />}
      </IconButton>
    </div>
  );
}

export function Facts({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="divide-y divide-slate-200 dark:divide-slate-800">
      {rows.map(([k, v], i) => (
        <div key={`${k}-${i}`} className="grid grid-cols-[8.5rem_minmax(0,1fr)] gap-4 py-2.5">
          <dt className={muted}>{k}</dt>
          <dd className={cx("break-words", strong)}>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

export function PortTable({ rows }: { rows: { port: number; service: string; detail?: ReactNode }[] }) {
  return (
    <table className="w-full text-left">
      <thead className={cx("border-b text-xs", rule, muted)}>
        <tr>
          <th className="w-16 py-2 pr-3 font-medium">Port</th>
          <th className="w-28 py-2 pr-3 font-medium">Service</th>
          <th className="py-2 font-medium">Software</th>
        </tr>
      </thead>
      <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
        {rows.map((r) => (
          <tr key={r.port} className="align-top">
            <td className={cx("py-2.5 pr-3 tabular-nums", strong)}>{r.port}</td>
            <td className={cx("py-2.5 pr-3 break-words", strong)}>{r.service}</td>
            <td className="py-2.5 break-words">{r.detail}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export const portRows = (ports: OpenPort[]) =>
  ports.map((p) => ({
    port: p.port,
    service: p.service,
    detail: (
      <>
        {portSoftware(p) || <span className={muted}>Not identified</span>}
        {p.ipv6 && <span className={cx("block", muted)}>{p.ipv6 === "only" ? "Answers only over IPv6" : "Also answers over IPv6"}</span>}
      </>
    ),
  }));

export function ScriptOutput({ scripts }: { scripts: { id: string; output: string }[] }) {
  return scripts.map((x) => (
    <details key={x.id} className="mt-1">
      <summary className={linkCls}>{x.id}</summary>
      <pre className="mt-2 overflow-x-auto rounded-lg bg-slate-900 p-3 font-mono text-xs leading-5 text-slate-200 dark:bg-slate-800">{x.output}</pre>
    </details>
  ));
}

export function ErrorText({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="text-red-700 dark:text-red-400">
      {children}
    </p>
  );
}

export function Switch({ label, hint, on, onChange }: { label: string; hint: string; on: boolean; onChange: (on: boolean) => void }) {
  return (
    <label className="flex cursor-pointer gap-3">
      <input type="checkbox" role="switch" className="mt-1.5 size-4 shrink-0 accent-sky-600" checked={on} onChange={() => onChange(!on)} />
      <span>
        <span className={cx("block font-medium", strong)}>{label}</span>
        <span className={muted}>{hint}</span>
      </span>
    </label>
  );
}

/** Text tabs used to narrow a list. */
export function FilterTabs<T extends string>({
  tabs,
  value,
  onChange,
  label,
}: {
  tabs: { key: T; label: string; count: number }[];
  value: T;
  onChange: (v: T) => void;
  label: string;
}) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-x-5 gap-y-1">
      {tabs.map((t) => (
        <button
          key={t.key}
          type="button"
          aria-pressed={value === t.key}
          onClick={() => onChange(t.key)}
          className={cx(
            "border-b-2 py-1 font-medium",
            value === t.key
              ? "border-sky-500 text-sky-700 dark:text-sky-400"
              : "border-transparent text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white",
          )}
        >
          {t.label} <span className="font-normal tabular-nums">{t.count}</span>
        </button>
      ))}
    </div>
  );
}

/** One part of a device's details */
export function DrawerSection({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className={cx("space-y-4 border-t px-5 py-7 sm:px-8", rule)}>
      <div className="flex min-h-9 items-center justify-between gap-4">
        <h3 className={cx("font-display text-lg tracking-tight", strong)}>{title}</h3>
        {action}
      </div>
      {children}
    </section>
  );
}
