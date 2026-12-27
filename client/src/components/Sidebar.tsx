import { useEffect, useRef } from "react";
import type { Device, DeviceKind } from "../../../shared/types.ts";
import { VIEWS, jumpTo, useSections, type View } from "../views.ts";
import { KIND_LABEL } from "./icons.tsx";
import { cx, linkCls, rule } from "./ui.tsx";

interface NavProps {
  view: View;
  /** Devices was chosen from the menu, so show the full list even if it's already open */
  onDevices: () => void;
}

/** Device types on this network, most common first. The chosen one stays listed even if a new scan finds none. */
export const kindCounts = (devices: Device[], chosen: DeviceKind | null) =>
  (Object.keys(KIND_LABEL) as DeviceKind[])
    .map((k) => ({ k, count: devices.filter((d) => d.kind === k).length }))
    .filter((x) => x.count > 0 || x.k === chosen)
    .sort((a, b) => b.count - a.count);

export function Sidebar({
  view,
  onDevices,
  devices,
  kind,
  onKind,
}: NavProps & {
  devices: Device[];
  kind: DeviceKind | null;
  onKind: (k: DeviceKind | null) => void;
}) {
  const type = (k: DeviceKind | null, label: string, count: number) => (
    <li key={label}>
      <button
        type="button"
        aria-pressed={kind === k}
        onClick={() => onKind(k)}
        className={cx("flex w-full justify-between py-1.5 pl-8 text-left", kind === k ? ON : OFF)}
      >
        {label} <span className="tabular-nums">{count}</span>
      </button>
    </li>
  );
  const sections = useSections(view);
  return (
    <nav aria-label="Dashboard" className="sticky top-16 hidden max-h-[calc(100vh-4rem)] w-56 shrink-0 overflow-y-auto py-10 pl-1 lg:block">
      <ul className={cx("border-l", rule)}>
        {VIEWS.map(([id, label]) => (
          <li key={id}>
            <a
              href={`#${id}`}
              aria-current={view === id ? "page" : undefined}
              onClick={id === "devices" ? onDevices : undefined}
              className={cx(
                "-ml-px block border-l py-1.5 pl-4",
                view === id ? cx("border-sky-500", ON) : cx("border-transparent hover:border-slate-400 dark:hover:border-slate-500", OFF),
              )}
            >
              {label}
            </a>
            {id === "devices" && view === id && (
              <ul aria-label="Device types" className="mb-2">
                {type(null, "All devices", devices.length)}
                {kindCounts(devices, kind).map(({ k, count }) => type(k, KIND_LABEL[k], count))}
              </ul>
            )}
            {view === id && sections.length > 0 && (
              <ul aria-label="On this page" className="mb-2">
                {sections.map(([section, title]) => (
                  <li key={section}>
                    <button type="button" onClick={() => jumpTo(section)} className={cx("w-full py-1.5 pl-8 text-left", OFF)}>
                      {title}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ul>
    </nav>
  );
}

/** The links to a page's sections, for when the window is too narrow for the sidebar */
export function SectionLinks({ view }: { view: View }) {
  return (
    <nav aria-label="On this page" className="mb-8 flex flex-wrap gap-x-5 gap-y-2 lg:hidden">
      {useSections(view).map(([id, label]) => (
        <button key={id} type="button" onClick={() => jumpTo(id)} className={linkCls}>
          {label}
        </button>
      ))}
    </nav>
  );
}

/** Replaces the sidebar when the window is too narrow for it. */
export function ViewTabs({ view, onDevices }: NavProps) {
  const bar = useRef<HTMLElement>(null);
  // Keep the current tab in sight when the row is wider than the window
  useEffect(() => {
    const tab = bar.current?.querySelector<HTMLElement>("[aria-current]");
    if (tab) bar.current!.scrollLeft = tab.offsetLeft - (bar.current!.clientWidth - tab.offsetWidth) / 2;
  }, [view]);
  return (
    <nav
      ref={bar}
      aria-label="Dashboard"
      className={cx("sticky top-16 z-20 flex gap-6 overflow-x-auto border-b bg-white px-4 [scrollbar-width:none] sm:px-6 lg:hidden dark:bg-slate-900", rule)}
    >
      {VIEWS.map(([id, label]) => (
        <a
          key={id}
          href={`#${id}`}
          aria-current={view === id ? "page" : undefined}
          onClick={id === "devices" ? onDevices : undefined}
          className={cx("shrink-0 border-b-2 py-3 whitespace-nowrap -outline-offset-2!", view === id ? cx("border-sky-500", ON) : cx("border-transparent", OFF))}
        >
          {label}
        </a>
      ))}
    </nav>
  );
}

const ON = "font-medium text-sky-700 dark:text-sky-400";
const OFF = "text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white";
