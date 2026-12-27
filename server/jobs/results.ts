import { whileOn } from "../current-network.ts";
import { broadcast, publishState } from "../live.ts";
import {
  archiveResultFile,
  finishedAt,
  isFrom,
  NETWORK_CHECK_KEY,
  parseDhcp,
  parsePrivilegedXml,
  pendingResultFiles,
  privilegedFindings,
  startedBefore,
} from "../scanner/privileged.ts";
import { store } from "../store.ts";
import type { OnNetwork } from "../store/on-network.ts";
import type { PrivilegedRequest } from "../../shared/types.ts";

let importing = false;
/**
 * Every few seconds, imports any finished result file for a pending request. Only our own expected paths are read. A
 * command only counts on the network it was made for, so moving to another one cancels it.
 */
export async function importPrivilegedResults() {
  const networkId = store.currentNetworkId;
  // Until it's clear which network this is, there's nowhere to save a result, and no reason to cancel anything
  if (store.connection !== "known" && store.connection !== "new") return;
  if (store.cancelRequestsFromOtherNetworks()) {
    broadcast("scan-error", { message: "Your Mac changed networks, so the Terminal command you were given was canceled. Its result won’t be used. Go back to that network to get a new one." });
    publishState();
  }
  if (!networkId) return;
  const requests = store.privilegedRequests;
  const networkReq = store.networkCheckRequest;
  const keys = Object.keys(requests);
  if (networkReq) keys.push(NETWORK_CHECK_KEY);
  if (importing || !pendingResultFiles(keys).length) return;
  importing = true;
  try {
    // The app may not have noticed yet that the Mac moved, so check before using a file
    await whileOn(networkId, (on) => importFiles(on, keys, requests, networkReq));
  } finally {
    importing = false;
  }
}

function importFiles(on: OnNetwork, keys: string[], requests: Record<string, PrivilegedRequest>, networkReq: PrivilegedRequest | null) {
  const files = pendingResultFiles(keys);
  const scan = store.lastScan;
  const gateway = scan?.network.gateway ?? null;
  for (const { mac, xml, file } of files) {
    try {
      const request = mac === NETWORK_CHECK_KEY ? networkReq! : requests[mac]!;
      // Left by an earlier command, which may have run on another network
      if (startedBefore(xml, request.createdAt)) {
        archiveResultFile(file, "-old");
        continue;
      }
      if (mac === NETWORK_CHECK_KEY) {
        const dhcp = parseDhcp(xml);
        if (!dhcp.checked) throw new Error("The result file has no DHCP check in it");
        const checkedAt = finishedAt(xml);
        store.saveDhcpCheck(on, { id: `dhcp-${checkedAt}`, checkedAt, source: "network-check", sourceMac: null, gateway, servers: dhcp.servers });
        archiveResultFile(file);
        console.log(`  Imported network DHCP check (${dhcp.servers.length} server(s))`);
        continue;
      }
      if (!isFrom(xml, mac)) throw new Error("Another device has that address now. Scan the network, then get a new command.");
      const parsed = parsePrivilegedXml(xml, mac, request.ip, request.command);
      const device = scan?.devices.find((d) => d.mac === mac);
      const name = device?.nickname ?? device?.hostname ?? request.ip;
      const result = { ...parsed, findings: privilegedFindings(parsed, name) };
      // The DHCP part of a device scan is network-wide, so it's recorded as its own check
      const dhcp = parsed.dhcpChecked
        ? { id: `dhcp-${parsed.finishedAt}`, checkedAt: parsed.finishedAt, source: "device-scan" as const, sourceMac: mac, gateway, servers: parsed.dhcpServers }
        : undefined;
      store.savePrivilegedResult(on, result, dhcp);
      archiveResultFile(file);
      console.log(`  Imported privileged scan for ${request.ip}`);
    } catch (e) {
      console.error(`Couldn't import privileged scan ${file}:`, e);
      try {
        archiveResultFile(file, "-failed"); // set aside so we don't retry forever
      } catch {
        /* ignore */
      }
      store.deletePrivilegedRequest(mac);
      broadcast("scan-error", { message: `Couldn’t use that command’s result. ${(e as Error).message}` });
    }
  }
  publishState();
}
