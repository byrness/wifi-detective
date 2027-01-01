import { useEffect, useRef, useState, useSyncExternalStore } from "react";

export const VIEWS = [
  ["overview", "Overview"],
  ["findings", "Findings"],
  ["devices", "Devices"],
  ["network", "Network"],
  ["health", "Health"],
  ["dhcp", "DHCP servers"],
  ["history", "Scan history"],
  ["settings", "Settings"],
] as const;

export type View = (typeof VIEWS)[number][0];

const current = (): View => VIEWS.find(([id]) => `#${id}` === location.hash.split("/")[0])?.[0] ?? "overview";

/** The device named in an address such as #devices/00:00:5e:00:53:01, which a notification opens */
const linkedDevice = () => location.hash.match(/^#devices\/([0-9a-f:]{17})$/)?.[1] ?? null;

/** Opens the device in the address, now and whenever one is put there. It's then taken out, so closing the panel stays closed. */
export function useLinkedDevice(open: (mac: string) => void) {
  const latest = useRef(open);
  useEffect(() => {
    latest.current = open;
  });
  useEffect(() => {
    const look = () => {
      const mac = linkedDevice();
      if (!mac) return;
      history.replaceState(null, "", "#devices");
      latest.current(mac);
    };
    look();
    window.addEventListener("hashchange", look);
    return () => window.removeEventListener("hashchange", look);
  }, []);
}

export const goTo = (view: View) => {
  location.hash = view;
};

/** The view lives in the address, so links, reloading and the back button all work. */
export function useView(): View {
  const [view, setView] = useState(current);
  useEffect(() => {
    const onChange = () => setView(current());
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  useEffect(() => {
    window.scrollTo(0, 0); // braces matter: newer browsers return a promise here
  }, [view]);
  return view;
}

/** The sections of the longer pages in order, for their menus. Some only appear when there's something to show in them. */
const SECTIONS: Partial<Record<View, [id: string, label: string][]>> = {
  health: [
    ["signal", "Wi-Fi signal"],
    ["rooms", "Rooms"],
    ["channel", "Channel"],
    ["device-signals", "Other devices"],
    ["speed", "Internet speed"],
    ["slowdown", "Slowdown"],
    ["data-usage", "Data usage"],
  ],
  settings: [
    ["networks", "Networks"],
    ["auto-scan", "Automatic scans"],
    ["presence", "Who’s here"],
    ["scan-time", "Scan time limit"],
    ["signal-checks", "Wi-Fi signal"],
    ["data-usage-checks", "Data usage"],
    ["router-details", "Router details"],
    ["trust", "Trusted devices"],
    ["wifi-names", "Wi-Fi names"],
    ["error-log", "Error log"],
    ["updates", "App updates"],
  ],
};

let onPage: readonly string[] = [];
const listeners = new Set<() => void>();
const setOnPage = (ids: readonly string[]) => {
  onPage = ids;
  for (const l of listeners) l();
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

/** Lets the menu know a section is on the page, for as long as it is */
export function useOnPage(id: string) {
  useEffect(() => {
    setOnPage([...onPage, id]);
    return () => setOnPage(onPage.filter((x) => x !== id));
  }, [id]);
}

/** The sections of a page that are there now. Empty for a page without a menu */
export function useSections(view: View) {
  const ids = useSyncExternalStore(subscribe, () => onPage);
  return (SECTIONS[view] ?? []).filter(([id]) => ids.includes(id));
}

/** Scrolls to a section, and moves the keyboard and screen readers there too */
export function jumpTo(id: string) {
  const title = document.getElementById(`${id}-title`);
  title?.closest("section")?.scrollIntoView();
  title?.focus({ preventScroll: true });
}
