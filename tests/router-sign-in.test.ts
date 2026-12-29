import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { setDataDir } from "../server/db.ts";
import { canSaveLogins, routerLogins, setVault } from "../server/router-logins.ts";
import { asus } from "../server/routers/asus.ts";
import { readRouter, signInAdapter } from "../server/routers/index.ts";
import { checkLogin, routerCertificate, SignInError, type SigningIn } from "../server/routers/session.ts";
import { tempDir } from "./helpers.ts";
import { asusSample } from "./routers/asus.ts";
import { mac } from "./routers/sample.ts";

const login = { username: "example", password: "p+ss/wörd&=" };
const TOKEN = "exampletoken0123456789abcdefghi";
const NET = "net-1";
const client = (n: number, over: object = {}) => [mac(n).toUpperCase(), { mac: mac(n).toUpperCase(), name: `isWL":"1`, isOnline: "1", isWL: "2", rssi: "-50", ...over }] as const;
const list = (...clients: (readonly [string, object])[]) => JSON.stringify({ get_clientlist: { ...Object.fromEntries(clients), maclist: clients.map(([m]) => m), ClientAPILevel: "5" } });
const DEVICES = list(client(2), client(3, { isWL: "1", rssi: "-70" }), client(4, { rssi: "-86" }), client(5, { isWL: "0", rssi: "" }), client(6, { isOnline: "0" }), client(7, { isWL: "9" }), client(8, { rssi: "" }));

// A stand-in router: its login page over HTTP, and everything else over HTTPS after signing in
let asked: string[] = [];
let loginReply: string;
let devices: string;
let port: number;
let securePort: number;
let secure: https.Server;
const plain = http.createServer((req, res) => {
  asked.push(`http ${req.method} ${req.url}`);
  res.end(asusSample.pages[req.url!] ?? "");
});
const certificate = () => {
  const dir = freshDir();
  const [key, cert] = [path.join(dir, "key.pem"), path.join(dir, "cert.pem")];
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", cert, "-days", "2", "-subj", "/CN=router.example"], { stdio: "ignore" });
  return { key: fs.readFileSync(key), cert: fs.readFileSync(cert) };
};
const base = tempDir();
const freshDir = () => fs.mkdtempSync(path.join(base, "data-"));
const listen = (s: http.Server | https.Server) => new Promise<number>((ready) => s.listen(0, "127.0.0.1", () => ready((s.address() as AddressInfo).port)));

before(async () => {
  secure = https.createServer(certificate(), (req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      asked.push(`${req.method} ${req.url}`);
      if (req.url === "/login.cgi") {
        const given = Buffer.from(new URLSearchParams(body).get("login_authorization") ?? "", "base64").toString();
        const right = given === `${login.username}:${login.password}` && req.headers["user-agent"]?.startsWith("asusrouter-");
        if (loginReply === "hang") return;
        return res.end(loginReply || (right ? JSON.stringify({ asus_token: TOKEN }) : `{"error_status":"3"}`));
      }
      const signedIn = req.headers.cookie === `asus_token=${TOKEN}`;
      res.end(signedIn && req.url!.startsWith("/appGet.cgi") ? devices : `{"error_status":"2"}`);
    });
  });
  [port, securePort] = await Promise.all([listen(plain), listen(secure)]);
});
after(() => {
  for (const s of [plain, secure]) {
    s.close();
    s.closeAllConnections();
  }
});

let locked = false;
beforeEach(() => {
  asked = [];
  loginReply = "";
  devices = DEVICES;
  locked = false;
  setDataDir(freshDir());
  // Stands in for the Keychain
  setVault({
    encrypt: async (text) => Buffer.from(text).toString("hex"),
    decrypt: async (secret) => {
      if (locked) throw new Error("denied");
      return Buffer.from(secret, "hex").toString();
    },
  });
});

const logins = { open: () => routerLogins.open(NET), stop: (p: string) => routerLogins.stop(NET, p) };
const read = () => readRouter("127.0.0.1", { port, securePort, limitMs: 5000, logins });
const certificateNow = (p = securePort) => routerCertificate(asus as SigningIn, "127.0.0.1", { port: p });
const signIn = async (l = login, fingerprint?: string) => {
  fingerprint ??= (await certificateNow()).fingerprint;
  await checkLogin(asus as SigningIn, "127.0.0.1", l, fingerprint, { port: securePort });
  await routerLogins.save(NET, l, fingerprint);
};
const sent = () => asked.filter((a) => !a.startsWith("http "));

test("signed in, it gives the router's own reading for each connected device, then signs out", async () => {
  await signIn();
  assert.deepEqual(sent(), ["POST /login.cgi", "GET /Logout.asp"], "checking a login leaves no session open");
  asked = [];
  const d = await read();
  assert.equal(d?.model, asusSample.model);
  assert.equal(d!.estimate, false);
  assert.equal(d!.note, undefined);
  const wifi = (band: string, strength: string | null, reading: string | null) => ({ type: "wifi", band, strength, reading });
  assert.deepEqual(Object.fromEntries(d!.links!), {
    [mac(2)]: wifi("5 GHz", "strong", "-50 dBm"),
    [mac(3)]: wifi("2.4 GHz", "fair", "-70 dBm"),
    [mac(4)]: wifi("5 GHz", "weak", "-86 dBm"),
    [mac(5)]: { type: "ethernet", band: null, strength: null, reading: null },
    [mac(8)]: wifi("5 GHz", null, null),
  });
  assert.deepEqual(sent(), ["POST /login.cgi", "GET /appGet.cgi?hook=get_clientlist()", "GET /Logout.asp"]);
});

test("without a saved password, it never tries to sign in", async () => {
  const d = await read();
  assert.deepEqual([d?.estimate, d?.links, d?.note?.tone], [true, null, "info"]);
  assert.deepEqual(sent(), []);
});

test("a wrong password isn't saved, and one that stops working is only tried once", async () => {
  await assert.rejects(signIn({ ...login, password: "wrong" }), (e: SignInError) => e instanceof SignInError && e.final);
  assert.deepEqual(routerLogins.status(NET), { saved: false, problem: null });

  await signIn();
  loginReply = `{"error_status":"3"}`;
  asked = [];
  for (let i = 0; i < 3; i++) {
    const d = await read();
    assert.deepEqual([d?.estimate, d?.links, d?.note?.tone], [true, null, "warning"]);
  }
  assert.equal(sent().filter((a) => a === "POST /login.cgi").length, 1);
  assert.match(routerLogins.status(NET).problem!, /didn’t accept/);
  loginReply = "";
  await signIn();
  assert.equal((await read())?.links?.size, 5, "signing in again starts it working");
});

test("a reply that isn't understood stops it too, but a busy router doesn't", async () => {
  await signIn();
  loginReply = `{"error_status":"9"}`;
  asked = [];
  assert.equal((await read())?.estimate, true);
  assert.deepEqual(sent(), ["POST /login.cgi"], "it said no, so there's no session to end");
  assert.equal(routerLogins.status(NET).problem, null);
  loginReply = "<html>Sign in</html>";
  asked = [];
  await read();
  assert.deepEqual(sent(), ["POST /login.cgi", "GET /Logout.asp"], "it may have signed in, so it signs out");
  assert.ok(routerLogins.status(NET).problem);
});

test("a router that signs in but never says so is signed out of", async () => {
  await signIn();
  loginReply = "hang";
  asked = [];
  const d = await readRouter("127.0.0.1", { port, securePort, limitMs: 1500, logins });
  assert.equal(d?.estimate, true);
  // The reading stops waiting at its limit, and the sign-out follows just after
  for (let i = 0; i < 40 && sent().length < 2; i++) await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(sent(), ["POST /login.cgi", "GET /Logout.asp"]);
});

test("nothing is sent to a router with another certificate", async () => {
  await signIn();
  secure.setSecureContext(certificate());
  asked = [];
  const d = await read();
  assert.deepEqual([d?.estimate, d?.note?.tone], [true, "warning"]);
  assert.deepEqual(sent(), []);
  assert.match(routerLogins.status(NET).problem!, /certificate has changed/);
  assert.equal(routerLogins.knows(NET, (await certificateNow()).fingerprint), "changed");
  await signIn();
  assert.equal((await read())?.links?.size, 5, "agreeing to the new one starts it working");
});

test("the certificate can be shown before anything is sent, and only the one agreed to is used", async () => {
  const c = await certificateNow();
  assert.deepEqual([c.name, c.issuer, c.verified], ["router.example", "router.example", false]);
  assert.match(c.fingerprint, /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
  assert.ok(Date.parse(c.expires!) > Date.now());
  assert.equal(routerLogins.knows(NET, c.fingerprint), null);
  assert.deepEqual(asked, []);

  await assert.rejects(signIn(login, c.fingerprint.replaceAll("0", "1").replaceAll("A", "B")), /wasn’t sent/);
  assert.deepEqual(asked, []);
  await signIn(login, c.fingerprint);
  assert.equal(routerLogins.knows(NET, c.fingerprint), "same");
});

test("a list that's missing, cut off or changed is never used", async () => {
  await signIn();
  for (const page of ["", "<html></html>", DEVICES.slice(0, DEVICES.length / 2), `{"get_clientlist":[]}`, `{"get_clientlist":{}}`]) {
    devices = page;
    const d = await read();
    assert.deepEqual([d?.links, d?.estimate, d?.note?.tone], [null, true, "warning"], page);
  }
  devices = list();
  assert.equal((await read())?.links?.size, 0, "an empty list is still a list");
  assert.equal(routerLogins.status(NET).problem, null);
});

test("a router with no secure address is never sent a password", async () => {
  await assert.rejects(certificateNow(port), /secure address/);
  assert.deepEqual(asked, []);
});

test("the password is kept encrypted, in a file only this account can read, and really removed", async () => {
  const dir = freshDir();
  setDataDir(dir);
  const file = path.join(dir, "router-logins.json");
  await signIn();
  const text = fs.readFileSync(file, "utf8");
  for (const secret of [login.username, login.password]) assert.ok(!text.includes(secret));
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(routerLogins.status(NET), { saved: true, problem: null });

  locked = true;
  const d = await read();
  assert.match(d!.note!.text, /macOS didn’t unlock/);
  assert.equal(routerLogins.status(NET).problem, null, "macOS may allow it next time");

  assert.ok(routerLogins.remove(NET));
  assert.deepEqual(fs.readdirSync(dir), []);
  assert.equal(routerLogins.remove(NET), false);
});

test("only the Mac app can save one, and only for a router that needs it", async () => {
  setVault(null);
  assert.equal(canSaveLogins(), false);
  await assert.rejects(routerLogins.save(NET, login, "AA"));
  assert.equal(signInAdapter(asusSample.model), asus);
  for (const model of [null, "BGW320-505", "TP-Link Deco"]) assert.equal(signInAdapter(model), null);
});
