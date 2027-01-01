import type { LogMegabytes } from "../../../../shared/types.ts";
import { updateSettings } from "../../api.ts";
import { ChoiceSetting } from "./ChoiceSetting.tsx";

const LARGEST: [LogMegabytes, string][] = [
  [1, "1 MB"],
  [5, "5 MB"],
  [10, "10 MB"],
  [25, "25 MB"],
  [50, "50 MB"],
];

export function ErrorLogSetting({ megabytes }: { megabytes: LogMegabytes }) {
  return (
    <ChoiceSetting
      id="error-log"
      title="Error log"
      label="Most space to use"
      options={LARGEST}
      value={megabytes}
      onChange={(logMegabytes) => updateSettings({ logMegabytes })}
    >
      Keeps a record of errors, scans and when your Mac slept, to help find out what went wrong. It stays on this Mac. IP and MAC addresses are taken out, but a
      name could still be in it, so look through it before you share it. When it’s full, the oldest entries are deleted to make room. Choosing a smaller size
      deletes them now. To see it, choose Help › Show Error Log.
    </ChoiceSetting>
  );
}
