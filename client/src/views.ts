import { useEffect, useState } from "react";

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

const current = (): View => VIEWS.find(([id]) => `#${id}` === location.hash)?.[0] ?? "overview";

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
