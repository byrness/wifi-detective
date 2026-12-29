import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ROUTER, tempDir } from "./helpers.ts";

// Stand-ins for the macOS commands, so this never touches a real network. Nothing else is on the PATH but /bin.
const bin = tempDir();
export const pings = path.join(bin, "pings.txt");
const COMMANDS = {
  // With FAKE_VPN, these addresses go through a VPN. "default" is one that carries everything
  route: `for ip; do :; done; echo "gateway: 192.0.2.1"; case " $FAKE_VPN " in *" $ip "*) echo "interface: utun4";; *) echo "interface: en0";; esac`,
  // FAKE_ARP adds other devices, as "ip=mac ip=mac"
  arp: `echo "? (192.0.2.1) at $FAKE_ROUTER on en0 ifscope [ethernet]"
for d in $FAKE_ARP; do echo "? (\${d%%=*}) at \${d#*=} on en0 ifscope [ethernet]"; done`,
  scutil: "cat > /dev/null",
  // Only used where nmap isn't installed
  which: `[ -x "${bin}/$1" ] && echo "${bin}/$1"`,
  nmap: `echo "Nmap version 7.95"`,
  traceroute: `[ -z "$FAKE_SECOND" ] || echo " 2  $FAKE_SECOND  5.0 ms"`,
  // The signal, then the noise and the band when they're asked for too
  osascript: `[ -n "$FAKE_CABLE" ] || case "$*" in *channelBand*) echo "-55 -92 2";; *) echo -55;; esac`,
  networkQuality: `sleep 3.5; [ -n "$FAKE_OFFLINE" ] || echo '{"dl_throughput":250000000,"ul_throughput":20000000}'`,
  // The address is the last argument
  ping: `for ip; do :; done; echo "$ip" >> "${pings}"
case " $FAKE_SILENT " in *" $ip "*) exit 2;; esac
i=0; while [ $i -lt 24 ]; do echo "64 bytes from $ip: icmp_seq=$i ttl=64 time=5.0 ms"; i=$((i+1)); done`,
};
for (const [name, script] of Object.entries(COMMANDS)) fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
process.env.PATH = `${bin}:/bin`;
os.networkInterfaces = () => ({
  en0: [{ address: "192.0.2.10", netmask: "255.255.255.0", family: "IPv4", mac: "00:00:5e:00:53:10", internal: false, cidr: "192.0.2.10/24" }],
  utun4: [{ address: "198.51.100.6", netmask: "255.255.255.255", family: "IPv4", mac: "00:00:00:00:00:00", internal: false, cidr: "198.51.100.6/32" }],
});

/** Back to an ordinary home network with nothing wrong */
export function resetMac() {
  Object.assign(process.env, { FAKE_ROUTER: ROUTER, FAKE_SILENT: "", FAKE_OFFLINE: "", FAKE_SECOND: "", FAKE_VPN: "", FAKE_ARP: "", FAKE_CABLE: "" });
  fs.writeFileSync(pings, "");
}
