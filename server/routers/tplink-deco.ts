import type { RouterAdapter } from "./adapter.ts";

/**
 * TP-Link's Deco mesh systems. Their device list needs the owner's TP-Link password and has no signal in it, so
 * connections are estimated instead. The model is only shown after signing in, too.
 */
export const tplinkDeco: RouterAdapter = {
  name: "TP-Link Deco",

  async detect(router) {
    // Other TP-Link routers have the same front page, so the wording of the Deco's own pages settles it
    const front = await router.get("/webpages/index.html");
    if (!front?.includes("tpEncrypt.js")) return null;
    const words = await router.get("/webpages/locale/en_US/lan.js");
    return words && /\bMAIN_DECO:"/.test(words) && /\bROUTER_INFORMATION:"Deco /.test(words) ? "TP-Link Deco" : null;
  },

  estimate: true,
  note: {
    tone: "info",
    text: "Deco doesn’t share how well it hears each device, so this is a best effort based on how reliably devices reply to this Mac. Phones and other battery devices can look worse than they are, because they nap to save power.",
  },
};
