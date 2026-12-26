import { merakiMx } from "../../server/routers/meraki-mx.ts";
import { mac, type RouterSample } from "./sample.ts";

const port = (name: string, link: boolean, inet: boolean) => ({ dev: "wired0", name, mac: mac(1), ip: link ? "192.0.2.20" : "", link, eth_speed: link ? "1 Gbps" : "unknown", dns: inet, inet, lan: link, ipconflict: false });

/** The page behind its status page */
export const statusPage = ({ model = "MX75", inet = true as unknown, ports = [port("Internet 1", true, true), port("Internet 2", false, false)] as unknown } = {}) =>
  JSON.stringify({
    config: { mac: mac(1), iswireless: false, iswired: true, num_switch_ports: 13, node_name: "Example", network_name: "Example", product_model: model, claimed: true },
    client: { ip: "192.0.2.10", mac: mac(2) },
    connection_state: { state: "gateway", wired_ip: "192.0.2.20", eth_speed: "1 Gbps", wired_uplinks: ports, dns: true, inet, wan_inet: inet, cellular_state: "connecting" },
    containers: [],
  });

export const merakiMxSample: RouterSample = {
  adapter: merakiMx,
  model: "Meraki MX75",
  pages: {},
  named: { name: "00005e005301.devices.meraki.direct", sentFrom: "/", sentTo: "https://00005e005301.devices.meraki.direct:8092/index.html", pages: { "/index.json": statusPage() } },
  devicePages: [],
  devices: null,
  line: {
    page: "/index.json",
    text: statusPage(),
    reading: { up: true, errors: null, ports: [{ name: "Internet 1", state: "up" }, { name: "Internet 2", state: "unplugged" }] },
  },
};
export { port };
