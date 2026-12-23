import { tplinkDeco } from "../../server/routers/tplink-deco.ts";
import type { RouterSample } from "./sample.ts";

export const tplinkDecoSample: RouterSample = {
  adapter: tplinkDeco,
  model: "TP-Link Deco",
  pages: {
    "/webpages/index.html": `<!DOCTYPE html><html><head><title id="title">Opening...</title></head><body><script src="js/libs/encrypt.js"></script><script src="js/libs/tpEncrypt.js"></script></body></html>`,
    "/webpages/locale/en_US/lan.js": `$.su.CHAR={NETWORK_MAP:{INTERNET:"Internet",ROUTER:"Deco",MAIN_DECO:"Main Deco",ROUTER_INFORMATION:"Deco Information"}};`,
  },
  devicePages: [],
  devices: null,
};
