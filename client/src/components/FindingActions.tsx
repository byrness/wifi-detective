import { useState } from "react";
import type { Finding } from "../../../shared/types.ts";
import { acceptFinding, unacceptFinding, updateDevice } from "../api.ts";
import { timeAgo } from "../format.ts";
import { Button, ErrorText, cx, inputCls, muted, strong } from "./ui.tsx";

/** What you can do about a finding here: accept it, or, for a new device, say you've looked at it. */
export function FindingActions({ finding: f, networkId }: { finding: Finding; networkId: string }) {
  const [asking, setAsking] = useState(false);
  const [note, setNote] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const act = (p: Promise<unknown>) => {
    setErr(null);
    p.then(() => setAsking(false)).catch((e: Error) => setErr(e.message));
  };
  const error = err && <ErrorText>{err}</ErrorText>;

  if (f.id.startsWith("device-new:")) {
    const mac = f.deviceMac!;
    return (
      <div className="mt-4 space-y-2">
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => act(updateDevice(mac, { trusted: true, networkId }))}>Trust device</Button>
          <Button onClick={() => act(updateDevice(mac, { reviewed: true, networkId }))}>Mark as reviewed</Button>
        </div>
        <p className={muted}>Reviewing clears this without trusting the device.</p>
        {error}
      </div>
    );
  }

  if (f.accepted) {
    return (
      <div className="mt-4 space-y-2">
        <p className={muted}>
          Accepted {timeAgo(f.accepted.at)}
          {f.accepted.note && `: “${f.accepted.note}”`}
        </p>
        <Button onClick={() => act(unacceptFinding(networkId, f.id))}>Stop accepting</Button>
        {error}
      </div>
    );
  }

  if (!asking) {
    return (
      <div className="mt-4">
        <Button onClick={() => setAsking(true)}>Accept this finding</Button>
      </div>
    );
  }
  return (
    <form
      className="mt-4 max-w-xl space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        act(acceptFinding(networkId, f.id, note));
      }}
    >
      <label className="block">
        <span className={cx("mb-1 block font-medium", strong)}>Why is this all right? (optional)</span>
        <input autoFocus maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} className={cx("w-full", inputCls)} />
      </label>
      <p>It moves to the accepted list and stops lowering your score. If its severity or the facts behind it change, it comes back.</p>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="primary">
          Accept
        </Button>
        <Button onClick={() => setAsking(false)}>Cancel</Button>
      </div>
      {error}
    </form>
  );
}
