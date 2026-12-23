import type { NetworkHealth, ScanResult } from "../../../shared/types.ts";
import { hasWeakSignal, linkText } from "../../../shared/signal.ts";
import { deviceName, timeAgo } from "../format.ts";
import { Section, cx, linkCls, muted, rule, strong } from "./ui.tsx";

/** How well the router hears the devices on its Wi-Fi, from the last scan, or an estimate if that's all there is. Only for supported routers. */
export function DeviceSignals({
  scan,
  history,
  onSelect,
  onShowWeak,
}: {
  scan: ScanResult;
  history: NetworkHealth["weakSignals"];
  onSelect: (mac: string) => void;
  onShowWeak: () => void;
}) {
  const details = scan.network.routerDetails;
  if (!details) return null;
  const { estimated, note } = details;
  const wifi = scan.devices.filter((d) => d.link?.strength);
  const weak = wifi.filter(hasWeakSignal);
  const count = (s: "strong" | "fair" | "weak") => wifi.filter((d) => d.link!.strength === s).length;
  // Everything behind another router or access point shares its one link
  const relays = scan.devices.filter((d) => d.kind === "router" && !d.isGateway && d.link?.type === "wifi");

  return (
    <Section id="device-signals" title="Other devices">
      {!details.readAt ? (
        <p className="max-w-2xl leading-6">
          {estimated
            ? "Your router didn’t reply steadily to this Mac during the last scan, so your other devices couldn’t be judged fairly. Moving this Mac closer to the router may help, then scan again."
            : "Your router didn’t give its list of devices during the last scan, so their signal isn’t known. The next scan tries again."}
        </p>
      ) : wifi.length === 0 ? (
        <p>{estimated ? "No devices replied enough to judge in the last scan." : "Your router listed no signal for the devices in the last scan."}</p>
      ) : (
        <div className="space-y-5">
          <div>
            <p className={cx("text-base font-medium", weak.length ? "text-amber-700 dark:text-amber-400" : "text-emerald-700 dark:text-emerald-400")}>
              {estimated
                ? weak.length === 0
                  ? "No devices seem to have a poor connection"
                  : `${weak.length} of ${wifi.length} ${wifi.length === 1 ? "device" : "devices"} ${weak.length === 1 ? "seems" : "seem"} to have a poor connection`
                : weak.length === 0
                  ? "No Wi-Fi devices have a weak signal"
                  : `${weak.length} of ${wifi.length} Wi-Fi ${wifi.length === 1 ? "device" : "devices"} ${weak.length === 1 ? "has" : "have"} a weak signal`}
            </p>
            <p className="mt-1">
              {count("strong")} {estimated ? "good" : "strong"}, {count("fair")} fair, {count("weak")} {estimated ? "poor" : "weak"}
            </p>
          </div>
          {weak.length > 0 && (
            <>
              <ul className={cx("max-w-2xl divide-y divide-slate-200 border-y dark:divide-slate-800", rule)}>
                {weak.slice(0, 5).map((d) => {
                  const h = history[d.mac];
                  return (
                    <li key={d.mac} className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 py-3">
                      <button type="button" className={cx("min-w-0 truncate text-left", linkCls)} onClick={() => onSelect(d.mac)}>
                        {deviceName(d)}
                      </button>
                      <span>
                        {linkText(d.link!)}
                        {h && h.readings >= 3 && <span className={muted}>, {estimated ? "poor" : "weak"} in {h.weak} of its last {h.readings} readings</span>}
                      </span>
                    </li>
                  );
                })}
              </ul>
              <p className="max-w-2xl leading-6">
                {estimated
                  ? "Scan again before you change anything, as one poor result can be a passing thing. If it keeps happening, try moving the device closer to the router, or connecting it by cable."
                  : weak.length >= 3
                  ? "With several weak at once, the router’s position may be the cause. Moving it somewhere more central, or adding an access point, could help them all."
                  : `Moving ${weak.length === 1 ? "it" : "them"} closer to the router, or connecting by cable if you can, should help.`}
                {weak.some((d) => d.link!.band === "5 GHz") && " 2.4 GHz is slower than 5 GHz but reaches further, so it may suit a device that can’t move."}{" "}
                <button type="button" className={linkCls} onClick={onShowWeak}>
                  {estimated ? "Show these devices in the list" : "Show weak devices in the list"}
                </button>
              </p>
            </>
          )}
          {relays.map((d) => (
            <p key={d.mac} className="max-w-2xl leading-6">
              <button type="button" className={linkCls} onClick={() => onSelect(d.mac)}>
                {deviceName(d)}
              </button>{" "}
              reaches your router over Wi-Fi ({linkText(d.link!)}), so everything connected through it shares that link. A cable there would usually be faster.
            </p>
          ))}
        </div>
      )}
      {note && (
        <p className={cx("mt-4 max-w-2xl leading-6", note.tone === "warning" && "text-amber-700 dark:text-amber-400")}>
          <span className={cx("font-medium", note.tone === "info" && strong)}>{note.tone === "warning" ? "Warning:" : "Note:"}</span> {note.text}
        </p>
      )}
      <p className={cx("mt-4 max-w-2xl leading-6", muted)}>
        {estimated
          ? `${details.readAt ? `Estimated during the last scan, ${timeAgo(details.readAt)}. ` : ""}This is only checked during scans. `
          : `${details.readAt ? `Read from your router during the last scan, ${timeAgo(details.readAt)}. ` : ""}This is how well the router hears each device, and it’s only read during scans. `}
        <a href="#settings" className={linkCls}>
          Change this in Settings
        </a>
      </p>
    </Section>
  );
}
