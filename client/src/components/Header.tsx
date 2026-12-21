import { useEffect, useRef, useState } from "react";
import { Moon, Search, Sun } from "lucide-react";
import { IconButton, cx } from "./ui.tsx";

export function Logo() {
  return (
    <svg viewBox="0 0 32 32" className="size-7 shrink-0 text-sky-500 dark:text-sky-400" fill="none" stroke="currentColor" strokeWidth="2.25" strokeLinecap="round" aria-hidden>
      <circle cx="13.5" cy="13.5" r="10.5" />
      <path d="m21.2 21.2 7.8 7.8M8.3 11.6a7.3 7.3 0 0 1 10.4 0M10.9 14.8a3.7 3.7 0 0 1 5.2 0" />
      <circle cx="13.5" cy="17.8" r=".7" fill="currentColor" />
    </svg>
  );
}

export function Header({
  connected,
  query,
  onQuery,
  searchable,
}: {
  connected: boolean;
  query: string;
  onQuery: (q: string) => void;
  searchable: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [dark, setDark] = useState(() => document.documentElement.classList.contains("dark"));

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const cmdK = e.key.toLowerCase() === "k" && e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;
      const slash = e.key === "/" && !(e.target as HTMLElement).closest("input, textarea");
      if (!(cmdK || slash) || !input.current || document.querySelector("[role=dialog]")) return;
      e.preventDefault();
      input.current.focus();
      input.current.select();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const toggleTheme = () => {
    const next = !dark;
    document.documentElement.classList.toggle("dark", next);
    localStorage.setItem("theme", next ? "dark" : "light");
    setDark(next);
  };

  return (
    <header className="sticky top-0 z-30 border-b border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
      <div className="mx-auto flex h-16 max-w-7xl items-center gap-4 px-4 sm:px-6 lg:px-8">
        <a href="#overview" className="flex items-center gap-3 lg:w-56" aria-label="Wi-Fi Detective, go to the overview">
          <Logo />
          <span className="hidden font-display text-base font-medium tracking-tight whitespace-nowrap text-slate-900 sm:block dark:text-white">
            Wi-Fi Detective
          </span>
        </a>
        <div className="flex flex-1 justify-center">
          {searchable && (
            <label className="group flex h-10 w-full max-w-md items-center gap-3 rounded-lg px-3 ring-1 ring-slate-200 focus-within:ring-2 focus-within:ring-sky-500 hover:ring-slate-300 dark:bg-slate-800/75 dark:ring-white/5 dark:hover:ring-white/15 dark:focus-within:ring-sky-500">
              <Search size={16} className="shrink-0 text-slate-400" aria-hidden />
              <input
                ref={input}
                type="search"
                aria-label="Search devices"
                aria-keyshortcuts="Meta+K /"
                placeholder="Search devices"
                value={query}
                onChange={(e) => onQuery(e.target.value)}
                className="w-full min-w-0 bg-transparent text-base text-slate-900 outline-none placeholder:text-slate-500 sm:text-sm dark:text-white dark:placeholder:text-slate-400"
              />
              <kbd className="hidden font-sans text-xs text-slate-400 group-focus-within:hidden sm:block">⌘K</kbd>
            </label>
          )}
        </div>
        <div className="flex items-center justify-end gap-1 lg:w-56">
          {!connected && (
            <span role="status" className={cx("mr-2 text-sm font-medium text-red-700 dark:text-red-400")}>
              Disconnected
            </span>
          )}
          <IconButton onClick={toggleTheme} aria-label={dark ? "Use light theme" : "Use dark theme"}>
            {dark ? <Moon size={18} /> : <Sun size={18} />}
          </IconButton>
          <a
            href="https://github.com/byrness/wifi-detective"
            target="_blank"
            rel="noreferrer"
            aria-label="Wi-Fi Detective on GitHub"
            title="View on GitHub"
            className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-white"
          >
            <svg viewBox="0 0 16 16" className="size-[18px]" fill="currentColor" aria-hidden>
              <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z" />
            </svg>
          </a>
        </div>
      </div>
    </header>
  );
}
