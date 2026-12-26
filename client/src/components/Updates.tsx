import { useState } from "react";
import type { AppState, UpdateStatus } from "../../../shared/types.ts";
import { releasePage } from "../../../shared/release.ts";
import { checkForUpdate, downloadUpdate, restartToUpdate, updateSettings } from "../api.ts";
import { timeAgo } from "../format.ts";
import { Button, ErrorText, Section, Switch, cx, linkCls, muted, rule, strong } from "./ui.tsx";

/** What to say about an update, and the button that moves it along */
function UpdateStep({ update: { version, latest, stage, problem }, busy, onLater }: { update: UpdateStatus; busy: boolean; onLater?: () => void }) {
  const [err, setErr] = useState<string | null>(null);
  const act = (p: Promise<unknown>) => {
    setErr(null);
    p.catch((e: Error) => setErr(e.message));
  };
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
      <div role="status" className="min-w-0">
        <p className={cx("font-medium", strong)}>
          {stage === "ready"
            ? `Wi-Fi Detective ${latest} is ready to install`
            : stage === "downloading"
              ? `Downloading Wi-Fi Detective ${latest}…`
              : `Wi-Fi Detective ${latest} is available`}
        </p>
        <p>
          {stage === "ready"
            ? busy
              ? "You can restart once the scan or test has finished. It will also install when you quit."
              : "Restart to use it now, or it will install when you quit. Your data is kept."
            : stage === "downloading"
              ? "You can keep using the app."
              : `You have ${version}.`}{" "}
          <a href={releasePage(latest!)} target="_blank" rel="noreferrer" className={linkCls}>
            What’s new
          </a>
        </p>
        {!stage && problem && <ErrorText>{problem}</ErrorText>}
        {err && <ErrorText>{err}</ErrorText>}
      </div>
      <div className="flex gap-2">
        {stage === "ready" ? (
          <Button variant="primary" disabled={busy} onClick={() => act(restartToUpdate())}>
            Restart now
          </Button>
        ) : (
          <Button variant="primary" disabled={stage === "downloading"} onClick={() => act(downloadUpdate())}>
            {stage === "downloading" ? "Downloading…" : "Update"}
          </Button>
        )}
        {onLater && <Button onClick={onLater}>{stage === "downloading" ? "Hide" : "Later"}</Button>}
      </div>
    </div>
  );
}

/** Shown above every page. Hiding it lasts until the next step, or until the app is opened again. */
export function UpdateBanner({ update, busy }: { update: UpdateStatus; busy: boolean }) {
  const [hidden, setHidden] = useState<string | null>(null);
  const step = `${update.latest} ${update.stage}`;
  if (!update.latest || hidden === step) return null;
  return (
    <section aria-label="App update" className="border-b border-sky-200 bg-sky-50 dark:border-sky-900 dark:bg-sky-950/40">
      <div className="mx-auto w-full max-w-7xl px-4 py-3 leading-6 sm:px-6 lg:px-8">
        <UpdateStep update={update} busy={busy} onLater={() => setHidden(step)} />
      </div>
    </section>
  );
}

/** Only in the installed Mac app */
export function UpdateSetting({ update, state, busy }: { update: UpdateStatus; state: AppState; busy: boolean }) {
  const [err, setErr] = useState<string | null>(null);
  const act = (p: Promise<unknown>) => {
    setErr(null);
    p.catch((e: Error) => setErr(e.message));
  };
  return (
    <Section id="updates" title="App updates">
      <div className="max-w-2xl space-y-5 leading-7">
        <div className={cx("border-y py-3", rule)}>
          {update.latest ? (
            <UpdateStep update={update} busy={busy} />
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
              <div role="status">
                <p className={cx("font-medium", strong)}>Wi-Fi Detective {update.version}</p>
                {update.problem ? (
                  <ErrorText>{update.problem}</ErrorText>
                ) : (
                  <p className={muted}>{update.checkedAt ? `Up to date. Checked ${timeAgo(update.checkedAt)}.` : "Not checked yet."}</p>
                )}
              </div>
              <Button disabled={update.checking} onClick={() => act(checkForUpdate())}>
                {update.checking ? "Checking…" : "Check now"}
              </Button>
            </div>
          )}
        </div>
        <Switch
          label="Check for updates automatically"
          hint="Asks GitHub for the newest version when the app opens and once a day while it’s running. No scan data is sent, and nothing is downloaded until you choose to update."
          on={state.settings.updateChecks}
          onChange={(updateChecks) => act(updateSettings({ updateChecks }))}
        />
        {err && <ErrorText>{err}</ErrorText>}
      </div>
    </Section>
  );
}
