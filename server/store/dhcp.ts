import { db, str } from "./sql.ts";
import type { DhcpCheck, DhcpStatus } from "../../shared/types.ts";
import type { Row } from "./sql.ts";

const DHCP_STALE_DAYS = 7; // older DHCP checks no longer count toward findings or the score

function rowToDhcpCheck(r: Row): DhcpCheck {
  return {
    id: r.id as string,
    checkedAt: r.checked_at as string,
    source: r.source as DhcpCheck["source"],
    sourceMac: str(r.source_mac),
    gateway: str(r.gateway),
    servers: JSON.parse(r.servers_json as string),
  };
}

export function dhcpChecks(limit: number, networkId: string | null): DhcpCheck[] {
  return (db().prepare("SELECT * FROM dhcp_checks WHERE network_id IS ? ORDER BY checked_at DESC LIMIT ?").all(networkId, limit) as Row[]).map(
    rowToDhcpCheck,
  );
}

export function dhcpStatus(networkId: string | null): DhcpStatus {
  const [latest] = dhcpChecks(1, networkId);
  return { latest: latest ?? null, stale: latest ? isStale(latest) : false, staleAfterDays: DHCP_STALE_DAYS };
}

export const isStale = (c: DhcpCheck) => Date.now() - new Date(c.checkedAt).getTime() > DHCP_STALE_DAYS * 86_400_000;

export function writeDhcpCheck(c: DhcpCheck, networkId: string | null) {
  db()
    .prepare(
      "INSERT OR REPLACE INTO dhcp_checks (id, checked_at, source, source_mac, gateway, servers_json, network_id) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .run(c.id, c.checkedAt, c.source, c.sourceMac, c.gateway, JSON.stringify(c.servers), networkId);
}
