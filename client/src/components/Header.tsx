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
        <a href="#top" className="flex items-center gap-3 lg:w-56" aria-label="Wi-Fi Detective, back to top">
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
        <div className="flex items-center justify-end gap-3 lg:w-56">
          {!connected && (
            <span role="status" className={cx("text-sm font-medium text-red-700 dark:text-red-400")}>
              Disconnected
            </span>
          )}
          <IconButton onClick={toggleTheme} aria-label={dark ? "Use light theme" : "Use dark theme"}>
            {dark ? <Moon size={18} /> : <Sun size={18} />}
          </IconButton>
        </div>
      </div>
    </header>
  );
}
