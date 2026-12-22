import { useState } from "react";
import { reportUrl } from "../api.ts";
import { buttonCls, cx, rule, strong } from "./ui.tsx";

/** Saves the shown network's latest results as a web page to keep, print or send. */
export function ReportCard({ networkId }: { networkId: string }) {
  const [hideNames, setHideNames] = useState(true);
  return (
    <section aria-labelledby="report-title" className={cx("mt-8 flex flex-wrap items-center justify-between gap-x-8 gap-y-4 border-t pt-6", rule)}>
      <div className="max-w-xl">
        <h2 id="report-title" className={cx("font-medium", strong)}>
          Save a report
        </h2>
        <p className="mt-1">
          {hideNames
            ? "Safe to send to someone who’s helping you: devices are listed as “Printer 1”, and addresses and notes are left out."
            : "Includes device names, addresses and your notes. It’s a map of your network, so be careful who you send it to."}
        </p>
        <label className="mt-3 flex cursor-pointer items-center gap-3">
          <input type="checkbox" className="size-4 accent-sky-600" checked={hideNames} onChange={() => setHideNames(!hideNames)} />
          Leave out names and addresses
        </label>
      </div>
      <a href={reportUrl(networkId, hideNames)} download className={buttonCls("secondary")}>
        Save report
      </a>
    </section>
  );
}
