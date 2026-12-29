import { useState } from "react";
import type { Device, DhcpStatus, NetworkInfo, PrivilegedRequest } from "../../../shared/types.ts";
import { cancelDhcpCheck, prepareDhcpCheck } from "../api.ts";
import { deviceName, signalQuality, timeAgo } from "../format.ts";
import { PendingCommand } from "./PrivilegedSection.tsx";
import { Button, ErrorText, Facts, Section, cx, linkCls, muted, rule, strong } from "./ui.tsx";

const Mono = ({ children }: { children: React.ReactNode }) => <span className="font-mono text-[13px]">{children}</span>;

export function NetworkPanel({
  net,
  devices,
  routerPage,
  onSelect,
}: {
  net: NetworkInfo;
  devices: Device[];
  /** Null when it has none, or this Mac isn't on its network */
  routerPage: string | null;
  onSelect: (mac: string) => void;
}) {
  const w = net.wifi;
  const secure = !!w?.security && /WPA2|WPA3/.test(w.security);
  const with6 = devices.filter((d) => d.ipv6?.length).length;
  return (
    <div className="space-y-14">
      <Section id="network" title="Network">
        <div className="grid gap-x-12 md:grid-cols-2">
          <Facts
            rows={[
              ["Wi-Fi name", w?.ssid ?? "Hidden by macOS"],
              ["Security", <span className={secure || !w?.security ? "" : "font-medium text-red-700 dark:text-red-400"}>{w?.security ?? "Unknown"}</span>],
              ["Signal", w?.signalDbm != null ? `${signalQuality(w.signalDbm)} (${w.signalDbm} dBm)` : "Unknown"],
              ["Channel", w?.channel ?? "Unknown"],
              ["Standard", w?.phyMode ?? "Unknown"],
            ]}
          />
          <div className={cx("border-t md:border-t-0", rule)}>
            <Facts
              rows={[
                [
                  "Router",
                  <span className="flex flex-wrap items-baseline gap-x-4">
                    <Mono>{net.gateway ?? "Unknown"}</Mono>
                    {routerPage && (
                      <a className={linkCls} href={routerPage} target="_blank" rel="noreferrer">
                        Open router page
                      </a>
                    )}
                  </span>,
                ],
                ["This computer", <Mono>{net.ip}</Mono>],
                ["Subnet", <Mono>{net.cidr}</Mono>],
                ["Public IP", <Mono>{net.publicIp ?? "Unknown"}</Mono>],
                ["DNS", <Mono>{net.dnsServers.join(", ") || "Unknown"}</Mono>],
                ["IPv6", !net.ipv6 ? "Not checked yet" : net.ipv6.enabled ? `In use by ${with6} ${with6 === 1 ? "device" : "devices"}` : "Not in use"],
              ]}
            />
          </div>
        </div>
        {routerPage?.startsWith("https:") && (
          <p className={cx("mt-4 max-w-2xl leading-6", muted)}>
            Your browser may warn that the router page isn’t private. That’s common, because most routers make their own security certificate.
          </p>
        )}
      </Section>
      <PortForwards net={net} devices={devices} onSelect={onSelect} />
    </div>
  );
}

/** What the router lets in from the internet, as far as it will say. */
function PortForwards({ net, devices, onSelect }: { net: NetworkInfo; devices: Device[]; onSelect: (mac: string) => void }) {
  const open = net.portForwards?.filter((p) => p.enabled) ?? [];
  return (
    <Section id="forwards" title="Open to the internet">
      <div className="max-w-3xl space-y-4 leading-6">
        {!net.portForwards ? (
          <p>
            {net.portForwards === null
              ? "Your router answered but didn’t share the ports it opens, so this couldn’t be checked."
              : "Your router doesn’t offer this list, because UPnP is off or not supported, or the scan is from an older version."}{" "}
            Look for “port forwarding” in its settings to check.
          </p>
        ) : open.length === 0 ? (
          <p>Your router lists no open ports.</p>
        ) : (
          <>
            <p>Anyone on the internet can reach these. Remove any you don’t need in your router’s settings.</p>
            <div className="overflow-x-auto">
              <table className="w-full text-left">
                <thead className={cx("border-b text-xs", rule, muted)}>
                  <tr>
                    {["Port", "Goes to", "Its port", "Asked for by"].map((h) => (
                      <th key={h} className="py-2 pr-4 font-medium">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {open.map((p) => {
                    const d = devices.find((x) => x.ip === p.ip);
                    return (
                      <tr key={`${p.protocol}${p.externalPort}${p.ip}`} className="align-top">
                        <td className={cx("py-2.5 pr-4 whitespace-nowrap tabular-nums", strong)}>
                          {p.protocol} {p.externalPort}
                        </td>
                        <td className="py-2.5 pr-4">
                          {d ? (
                            <button type="button" className={cx("text-left", linkCls)} onClick={() => onSelect(d.mac)}>
                              {deviceName(d)}
                            </button>
                          ) : (
                            <>
                              <Mono>{p.ip}</Mono>, not found in this scan
                            </>
                          )}
                        </td>
                        <td className="py-2.5 pr-4 tabular-nums">{p.internalPort}</td>
                        <td className="py-2.5 break-words">{p.description || <span className={muted}>Doesn’t say</span>}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}
        {net.portForwards && <p className={muted}>Some routers leave out ports that were opened by hand in their settings.</p>}
      </div>
    </Section>
  );
}

export function DhcpPanel({
  dhcp,
  request,
  gateway,
  nmapInstalled,
  elsewhere,
}: {
  dhcp: DhcpStatus;
  request: PrivilegedRequest | null;
  gateway: string | null;
  nmapInstalled: boolean;
  /** The network to join to check it, when this Mac isn't on it */
  elsewhere?: string;
}) {
  const [err, setErr] = useState<string | null>(null);
  const c = dhcp.latest;
  const run = () => {
    setErr(null);
    prepareDhcpCheck().catch((e: Error) => setErr(e.message));
  };
  return (
    <Section
      id="dhcp"
      title="DHCP servers"
      aside={nmapInstalled && !request && !elsewhere && <Button onClick={run}>{c ? "Check again" : "Check now"}</Button>}
    >
      <div className="max-w-2xl space-y-4 leading-6">
        <p>
          Your router should be the only device handing out network settings. A second DHCP server is a classic way to intercept traffic.
          {elsewhere && nmapInstalled && ` Connect to ${elsewhere} to ${c ? "check it again" : "check it"}.`}
          {!c &&
            !request &&
            !elsewhere &&
            (nmapInstalled
              ? " The check takes about 10 seconds and needs administrator rights, so you run it yourself in Terminal."
              : " Install nmap to check for one. Any device’s deep scan section shows how.")}
        </p>

        {c && !request && (
          <>
            {c.servers.length === 0 ? (
              <p>No DHCP server answered the last check.</p>
            ) : (
              <ul className={cx("divide-y divide-slate-200 border-y dark:divide-slate-800", rule)}>
                {c.servers.map((s) => {
                  const ok = s.server === (c.gateway ?? gateway);
                  return (
                    <li key={s.server} className="flex flex-wrap items-baseline gap-x-6 py-3">
                      <span className={cx("w-32 font-mono text-[13px]", strong)}>{s.server}</span>
                      <span className={cx("w-24 font-medium", ok ? "text-emerald-700 dark:text-emerald-400" : "text-red-700 dark:text-red-400")}>
                        {ok ? "Your router" : "Unexpected"}
                      </span>
                      {s.dns && <span className={muted}>Sends devices to DNS {s.dns}</span>}
                    </li>
                  );
                })}
              </ul>
            )}
            <p className={dhcp.stale ? "text-amber-700 dark:text-amber-400" : muted}>
              Checked {timeAgo(c.checkedAt)}.
              {dhcp.stale &&
                ` That’s more than ${dhcp.staleAfterDays} days old, so it no longer counts toward findings or the score. Check again for a current answer.`}
            </p>
          </>
        )}

        {request && (
          <PendingCommand request={request} onCancel={() => {
              setErr(null);
              cancelDhcpCheck().catch((e: Error) => setErr(e.message));
            }} note="The result is imported automatically, usually within 15 seconds." />
        )}
        {err && <ErrorText>{err}</ErrorText>}
      </div>
    </Section>
  );
}
