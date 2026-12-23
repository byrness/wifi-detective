import { asus } from "../../server/routers/asus.ts";
import type { RouterSample } from "./sample.ts";

/** Before signing in. tests/router-sign-in.test.ts covers the rest */
export const asusSample: RouterSample = {
  adapter: asus,
  model: "ASUS RT-EX100 Go",
  pages: {
    "/Main_Login.asp": `<html><head><title>ASUS Login</title><style>.prod_madelName{ font-size: 26pt; }</style></head><body><div class="prod_madelName">RT-EX100 Go</div><form method="post" name="form" action="login_v2.cgi"></form></body></html>`,
  },
  devicePages: [],
  devices: null,
};
