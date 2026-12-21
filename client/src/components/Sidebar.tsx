import { useEffect, useState } from "react";
import type { Device, DeviceKind } from "../../../shared/types.ts";
import { KIND_LABEL } from "./icons.tsx";
import { cx, strong } from "./ui.tsx";

const SECTIONS = [
  ["findings", "Findings"],
  ["devices", "Devices"],
  ["network", "Network"],
  ["dhcp", "DHCP servers"],
  ["history", "Scan history"],
] as const;

export function Sidebar({
  devices,
  kind,
  onKind,
}: {
  devices: Device[];
  kind: DeviceKind | null;
  onKind: (k: DeviceKind | null) => void;
}) {
  const [active, setActive] = useState<string>("findings");

  useEffect(() => {
    const onScroll = () => {
      let current: string = SECTIONS[0][0];
      for (const [id] of SECTIONS) if ((document.getElementById(id)?.getBoundingClientRect().top ?? Infinity) < 200) current = id;
      const atEnd = window.scrollY > 0 && window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4;
      setActive(atEnd ? SECTIONS[SECTIONS.length - 1]![0] : current);
    };
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  const kinds = (Object.keys(KIND_LABEL) as DeviceKind[])
    .map((k) => ({ k, count: devices.filter((d) => d.kind === k).length }))
    .filter((x) => x.count > 0)
    .sort((a, b) => b.count - a.count);

  return (
    <nav aria-label="Dashboard" className="sticky top-16 hidden max-h-[calc(100vh-4rem)] w-56 shrink-0 overflow-y-auto py-14 pl-1 lg:block">
      <NavGroup title="This network">
        {SECTIONS.map(([id, label]) => (
          <li key={id}>
            <a href={`#${id}`} aria-current={active === id ? "location" : undefined} className={itemCls(active === id)}>
              {label}
            </a>
          </li>
        ))}
      </NavGroup>
      <NavGroup title="Device types">
        {kinds.map(({ k, count }) => (
          <li key={k}>
            <button
              type="button"
              aria-pressed={kind === k}
              onClick={() => {
                onKind(kind === k ? null : k);
                document.getElementById("devices")?.scrollIntoView();
              }}
              className={cx(itemCls(kind === k), "flex w-full justify-between text-left")}
            >
              {KIND_LABEL[k]} <span className="tabular-nums">{count}</span>
            </button>
          </li>
        ))}
      </NavGroup>
    </nav>
  );
}

const itemCls = (on: boolean) =>
  cx(
    "-ml-px block border-l py-1.5 pl-4",
    on
      ? "border-sky-500 font-medium text-sky-700 dark:text-sky-400"
      : "border-transparent text-slate-500 hover:border-slate-400 hover:text-slate-900 dark:text-slate-400 dark:hover:border-slate-500 dark:hover:text-white",
  );

function NavGroup({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="mb-9">
      <h2 className={cx("mb-3 font-display font-medium", strong)}>{title}</h2>
      <ul className="border-l border-slate-200 dark:border-slate-800">{children}</ul>
    </div>
  );
}
