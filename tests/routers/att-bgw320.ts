import { attBgw320 } from "../../server/routers/att-bgw320.ts";
import { mac, type RouterSample } from "./sample.ts";

const row = (heading: string, value: string) => `<tr><th scope="row">${heading}</th><td class="col2">\n${value}\n</td></tr>\n`;
export const entry = (address: string, status: string, connection: string, speed = "") =>
  row("MAC Address", address) +
  row("IPv4 Address / Name", "192.0.2.20\n / example") +
  row("Status", status) +
  `<tr><th scope="row">Connection Type</th>\n<td class="col2"><pre class="column">${connection}\n</pre></td></tr>\n` +
  `<tr><th scope="row">Connection Speed</th>\n${speed}</td></tr>\n` +
  row("Mesh Client", "No") +
  `<tr><td colspan="2"><hr class="reshr" noshade="noshade" /></td></tr>\n`;
const wifi = (bars: number, band: string) =>
  `Wi-Fi <img src="/images/signal-strength-${bars}-bar.png" alt="Wi-Fi ${bars} bar${bars === 1 ? "" : "s"}" />&nbsp; <br />${band}<br />Type: Home<br />Name: Example`;

const stat = (heading: string, value: string | number) => `<tr>\n<th scope="row" width="47%">${heading}</th>\n<td>${value}</td>\n</tr>\n`;
/** The Broadband Status page */
export const linePage = (state: string, received: string | number, sent: string | number, bytes: [string | number, string | number] = [5_000_000_000, 700_000_000]) => `<html><body><table>
<tr><th scope="row" width="47%">Broadband Connection Source</th><td class="col2">\nFIBER\n</td></tr>
<tr><th scope="row" width="47%">Broadband Connection</th>\n<td class="col2">\n${state}\n</td>\n</tr>
</table><h2>IPv4 Statistics</h2><table>
${stat("Receive Bytes", bytes[0])}${stat("Transmit Bytes", bytes[1])}${stat("Receive Drops", 900)}${stat("Transmit Drops", 800)}${stat("Receive Errors", received)}${stat("Transmit Errors", sent)}${stat("Collisions", 70)}</table>
<h2>IPv6 Statistics</h2><table>${stat("Transmit Errors", 60)}</table></body></html>`;

export const attBgw320Sample: RouterSample = {
  adapter: attBgw320,
  model: "BGW320-505",
  pages: {
    "/cgi-bin/sysinfo.ha": `<table><tr>\n  <th scope="row">Manufacturer</th>\n  <td class="col2">Example</td></tr>\n<tr><th scope="row">Model Number</th>\n  <td class="col2">BGW320-505</td></tr>\n<tr><th scope="row">Time Since Last Reboot</th>\n  <td class="col2">03:08:08:51</td></tr></table>`,
    "/cgi-bin/devices.ha": `<html><body><table>\n${[
      entry(mac(2), "on", wifi(2, "5 GHz Radio-2")),
      entry(mac(3).toUpperCase(), "on", wifi(3, "2.4 GHz")),
      entry(mac(4), "on", wifi(5, "5 GHz Radio-1")),
      entry(mac(5), "on", "Ethernet LAN-2", '<td class="col2">1000Mbps\tfullduplex\n'),
      entry(mac(6), "off", "Wi-Fi<br />5 GHz<br />Type: Home<br />Name: Example"),
      entry(mac(7), "on", "Wi-Fi<br />5 GHz<br />Type: Home<br />Name: Example"),
    ].join("")}</table></body></html>`,
  },
  devicePages: ["/cgi-bin/devices.ha"],
  devices: {
    [mac(2)]: { type: "wifi", band: "5 GHz", strength: "weak", reading: "2 of 5 bars" },
    [mac(3)]: { type: "wifi", band: "2.4 GHz", strength: "fair", reading: "3 of 5 bars" },
    [mac(4)]: { type: "wifi", band: "5 GHz", strength: "strong", reading: "5 of 5 bars" },
    [mac(5)]: { type: "ethernet", band: null, strength: null, reading: null },
    [mac(7)]: { type: "wifi", band: "5 GHz", strength: null, reading: null },
  },
  line: { page: "/cgi-bin/broadbandstatistics.ha", text: linePage("Up", 12, 5), reading: { up: true, errors: 17 }, traffic: { received: 5_000_000_000, sent: 700_000_000, uptimeSeconds: 288_531 } },
};
