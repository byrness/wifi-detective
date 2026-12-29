import { useState } from "react";
import type { NetworkSummary } from "../../../shared/types.ts";
import { forgetNetwork } from "../api.ts";
import { Button, ErrorText } from "./ui.tsx";

/**
 * Deletes everything saved about a network, after asking, so that it's treated as one that's never been scanned.
 * The button and the question share a row, so it works wherever there's room for a button.
 */
export function DeleteScans({ network: n, onDeleted }: { network: NetworkSummary; onDeleted: (id: string) => void }) {
  const [asking, setAsking] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const scans = `${n.scanCount} ${n.scanCount === 1 ? "scan" : "scans"}`;

  if (!asking) return <Button onClick={() => setAsking(true)}>Delete scans</Button>;
  return (
    <div role="alert" className="w-full space-y-3 rounded-lg bg-red-50 px-4 py-3 text-red-900 dark:bg-red-950/40 dark:text-red-200">
      <p className="font-medium">
        Delete {n.scanCount === 1 ? "the only scan" : `all ${scans}`} of {n.name}?
      </p>
      <p className="leading-6">
        Its history, findings, deep scans and DHCP checks are deleted, and so are devices you’ve only seen on it. Its next scan treats it as a
        network Wi-Fi Detective has never seen. Backups made when the app was updated hold copies of every network, so they’re deleted too. This
        can’t be undone.
      </p>
      <div className="flex flex-wrap gap-2">
        <Button
          className="bg-red-600! text-white! hover:bg-red-500!"
          onClick={() => {
            setErr(null);
            forgetNetwork(n.id)
              .then(() => onDeleted(n.id))
              .catch((e: Error) => setErr(e.message));
          }}
        >
          Delete {scans}
        </Button>
        <Button onClick={() => setAsking(false)}>Cancel</Button>
      </div>
      {err && <ErrorText>{err}</ErrorText>}
    </div>
  );
}
