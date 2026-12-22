import { useState } from "react";
import type { NmapResult, ToolStatus } from "../../../shared/types.ts";
import { refreshTools } from "../api.ts";
import { Button, Command, ErrorText, ScriptOutput, cx, linkCls, muted, strong } from "./ui.tsx";

const INSTALL_CMD = "brew install nmap";

export function NmapNotice({ tools }: { tools: ToolStatus }) {
  const [checking, setChecking] = useState(false);
  const [stillMissing, setStillMissing] = useState(false);

  if (tools.nmap.installed) {
    return <p className={muted}>Uses nmap {tools.nmap.version} to identify software versions and run its safe checks.</p>;
  }

  const check = async () => {
    setChecking(true);
    setStillMissing(false);
    try {
      await refreshTools();
    } finally {
      setChecking(false);
      setStillMissing(true); // only visible if this notice is still rendered, i.e. nmap is still missing
    }
  };

  return (
    <div className="space-y-3 rounded-2xl bg-sky-50 p-5 leading-6 dark:bg-slate-800/60 dark:ring-1 dark:ring-white/10">
      <p className="font-display text-base text-sky-900 dark:text-sky-400">Get more detail with nmap</p>
      <p className="text-sky-900 dark:text-slate-300">
        Deep scans work without it, but nmap can also report exact software versions and run safe security checks, such as spotting anonymous FTP.
      </p>
      {tools.brew ? (
        <Command command={INSTALL_CMD} />
      ) : (
        <p className="text-sky-900 dark:text-slate-300">
          Install{" "}
          <a className={linkCls} href="https://brew.sh" target="_blank" rel="noreferrer">
            Homebrew
          </a>{" "}
          and run <code className="font-mono text-[13px]">{INSTALL_CMD}</code>, or use the installer from{" "}
          <a className={linkCls} href="https://nmap.org/download.html#macosx" target="_blank" rel="noreferrer">
            nmap.org
          </a>
          .
        </p>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="primary" onClick={check} disabled={checking}>
          {checking ? "Checking…" : "I’ve installed it, check again"}
        </Button>
        {stillMissing && !checking && <span role="status">Still not found.</span>}
      </div>
    </div>
  );
}

export function NmapResults({ nmap }: { nmap: NmapResult }) {
  if (nmap.status === "missing") return null;
  return (
    <div>
      <h4 className={cx("mb-2 font-medium", strong)}>Service fingerprints</h4>
      {nmap.status === "skipped" && <p>{nmap.note}</p>}
      {nmap.status === "error" && <ErrorText>nmap failed: {nmap.note}</ErrorText>}
      {nmap.status === "ok" && nmap.note && <p className="mb-4">{nmap.note}</p>}
      {nmap.status === "ok" && nmap.services.length === 0 && <p>nmap couldn’t identify the services.</p>}
      <ul className="space-y-4">
        {nmap.services.map((s) => (
          <li key={s.port} className="flex gap-3">
            <span className="w-12 shrink-0 tabular-nums">{s.port}</span>
            <div className="min-w-0 flex-1">
              <p className={strong}>
                {[s.product ?? s.name, s.version].filter(Boolean).join(" ") || "Not identified"}{" "}
                {s.extrainfo && <span className={muted}>{s.extrainfo}</span>}
              </p>
              <ScriptOutput scripts={s.scripts} />
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
