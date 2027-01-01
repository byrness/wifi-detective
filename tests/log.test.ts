import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import dgram from "node:dgram";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, beforeEach, describe, test, type TestContext } from "node:test";
import { startServer, type RunningServer } from "../server/app.ts";
import { live } from "../server/live.ts";
import { logFile, note, recordErrors, recordSleep, setLogLimit, startLog, withoutPrivateDetails, wholeNames } from "../server/log.ts";
import { mdnsBrowse } from "../server/net/multicast.ts";
import { onvifDiscover } from "../server/net/onvif.ts";
import { LOG_MEGABYTES, type AppState } from "../shared/types.ts";
import { resetMac } from "./fake-mac.ts";
import { tempDir } from "./helpers.ts";

const MB = 1_000_000;
const base = tempDir();
let dir: string;
let n = 0;
beforeEach(() => startLog((dir = path.join(base, `log-${n++}`))));

const current = () => path.join(dir, "wifi-detective.log");
const previous = () => path.join(dir, "wifi-detective.previous.log");
const read = (file = current()) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "");
const size = (file: string) => (fs.existsSync(file) ? fs.statSync(file).size : 0);
const total = () => size(current()) + size(previous());
/** Fills a file with numbered lines of 100 bytes */
const fill = (file: string, bytes: number, label = "old") => {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, Array.from({ length: bytes / 100 }, (_, i) => `${label} ${i} `.padEnd(99, ".") + "\n").join(""));
};
/** Records console.error for one test, without printing it */
function recording(t: TestContext) {
  const printed = t.mock.method(console, "error", () => {});
  const stop = recordErrors();
  t.after(stop);
  return printed;
}

describe("the size limit", () => {
  test("is never passed, and the newest entries are kept", () => {
    setLogLimit(1);
    let most = 0;
    for (let i = 0; i < 400; i++) {
      note(`entry ${i} ${"é".repeat(3000)}`); // 2 bytes each, so counting characters would go over
      most = Math.max(most, total());
    }
    assert.ok(most <= MB, `${most} bytes`);
    assert.ok(most > MB / 2, "it uses the space it's given");
    assert.match(read(), /entry 399 /);
    assert.ok(!(read(previous()) + read()).includes("entry 0 "));
    assert.deepEqual(fs.readdirSync(dir).sort(), ["wifi-detective.log", "wifi-detective.previous.log"]);
  });

  test("cuts an entry that's far too long, quickly and without leaving part of an address", () => {
    setLogLimit(1);
    const from = Date.now();
    note("x".repeat(3 * MB));
    note(`${"word ".repeat(1598)}a 192.0.2.10 ${"word ".repeat(MB)}`); // the limit falls inside the address
    assert.ok(Date.now() - from < 500);
    assert.ok(size(current()) < 10_000);
    assert.match(read(), /word a \[cut short\]\n$/);
    assert.doesNotMatch(read(), /192/);
  });

  test("applies at once when it's made smaller, and keeps the newest whole lines", () => {
    setLogLimit(10);
    fill(previous(), 4 * MB);
    fill(current(), 4 * MB, "new");
    setLogLimit(1);
    assert.ok(total() <= MB);
    assert.match(read(), /^new \d+ /);
    assert.ok(read().includes("new 39999 "));
    assert.match(read(previous()), /^old \d+ /);
  });

  test("keeps an entry that only just fits, and stays within the limit if there are no whole ones", () => {
    fill(current(), 0.6 * MB); // 100 bytes each, so the cut falls exactly between two
    fs.writeFileSync(previous(), "x".repeat(0.6 * MB));
    setLogLimit(1);
    assert.equal(size(current()), MB / 2);
    assert.match(read(), /^old 1000 /);
    assert.ok(size(previous()) <= MB / 2, `${size(previous())} bytes`);
  });

  test("leaves the log alone when it's made larger", () => {
    setLogLimit(1);
    note("kept");
    setLogLimit(50);
    note("added");
    assert.match(read(), /kept\n.*added\n$/);
  });

  test("starting the app doesn't shorten a large log before the limit is known, or let it grow past it", (t) => {
    recording(t);
    fill(previous(), 25 * MB);
    fill(current(), 20 * MB, "new");
    note("starting");
    assert.equal(size(previous()), 25 * MB);
    assert.ok(size(current()) > 20 * MB);
    startLog(dir);
    fill(previous(), 0.5 * MB); // as full as the smallest limit allows
    fill(current(), 0.5 * MB, "new");
    console.error("couldn't start");
    assert.ok(total() <= MB);
    assert.match(read(previous()), /^new/);
    assert.match(read(), /ERROR couldn't start\n$/);
  });

  test("starting the app doesn't push out the older file, and its first entries are kept until the limit is known", () => {
    fill(previous(), 0.5 * MB);
    fill(current(), 2 * MB, "new"); // the limit was raised, so there's room for more
    note("starting");
    note("still starting");
    assert.match(read(previous()), /^old/);
    setLogLimit(10);
    assert.match(read(previous()), /^old/);
    assert.match(read(), /INFO starting\n.*INFO still starting\n$/);
  });

  test("more first entries than fit are cut to the newest whole ones", (t) => {
    recording(t);
    const many = () => {
      fill(current(), 0.5 * MB);
      for (let i = 0; i < 300; i++) note(`entry ${i}\n${"x".repeat(4000)}`);
    };
    const whole = () => {
      assert.ok(total() <= MB, `${total()} bytes`);
      assert.match(read(), /^\d{4}-.* INFO entry \d+\n/);
      assert.match(read(), /INFO entry 299\n/);
    };
    many();
    setLogLimit(1);
    whole();
    startLog((dir = path.join(base, `log-${n++}`)));
    many();
    console.error("couldn't start");
    whole();
    assert.match(read(), /ERROR couldn't start\n$/);
  });

  test("an error before the limit is known is written at once, after what was waiting", (t) => {
    recording(t);
    fill(current(), 2 * MB);
    note("starting");
    console.error("couldn't start");
    assert.match(read(), /^.*INFO starting\n.*ERROR couldn't start\n$/);
  });
});

describe("writing", () => {
  test("does nothing until the log is started", () => {
    const run = spawnSync(process.execPath, ["--import", "tsx", "-e", `import("./server/log.ts").then((m) => { m.note("x"); m.setLogLimit(1); console.log(m.logFile()); })`], { encoding: "utf8" });
    assert.equal(run.stdout.trim(), "null", run.stderr);
  });

  test("gives each entry a time and a kind, and only this account can open it", () => {
    note("one\ntwo");
    assert.match(read(), /^\d{4}-\d\d-\d\dT[\d:.]+Z INFO one\n {4}two\n$/);
    assert.equal(fs.statSync(current()).mode & 0o777, 0o600);
    assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
    assert.equal(logFile(), current());
  });

  test("a log that can't be written doesn't cause a problem, and the error is still printed", (t) => {
    const printed = recording(t);
    fs.writeFileSync(dir, "a file where the folder should be");
    assert.doesNotThrow(() => note("x"));
    assert.doesNotThrow(() => setLogLimit(1));
    console.error("still printed");
    assert.deepEqual(printed.mock.calls.map((c) => c.arguments), [["still printed"]]);
  });

  test("a folder this account was locked out of is opened again, and the first entry isn't lost", () => {
    fill(current(), 100);
    fs.chmodSync(dir, 0);
    assert.doesNotThrow(() => note("starting"));
    assert.match(read(), /^old 0 .*\n.*INFO starting\n$/);
  });

  test("a log whose size can't be read doesn't cause a problem, before or after the limit is known", (t) => {
    const printed = recording(t);
    fill(current(), 100);
    // Which paths do this depends on the version of Node
    t.mock.method(fs, "statSync", () => {
      throw Object.assign(new Error("EACCES: permission denied, stat"), { code: "EACCES" });
    });
    for (const step of [() => note("x"), () => console.error("printed"), () => setLogLimit(1), () => note("x"), () => console.error("printed")]) assert.doesNotThrow(step);
    assert.equal(printed.mock.callCount(), 2);
    assert.match(read(), /^old 0 \.+\n$/, "nothing is added to a log that may be full");
    assert.ok(!fs.existsSync(previous()), "or moved");
  });

  test("a large log that can't be shortened or deleted doesn't cause a problem either", (t) => {
    fill(current(), 2 * MB);
    fs.chmodSync(current(), 0o400);
    fs.chmodSync(dir, 0o500);
    t.after(() => fs.chmodSync(dir, 0o700));
    assert.doesNotThrow(() => setLogLimit(1));
    assert.equal(size(current()), 2 * MB);
  });

  test("nothing is added while the older file is too large to fit, until it can be shortened", (t) => {
    fill(previous(), 2 * MB);
    fs.chmodSync(previous(), 0o400);
    const remove = t.mock.method(fs, "rmSync", () => {
      throw new Error("can't be deleted");
    });
    setLogLimit(1);
    note("too much");
    assert.equal(total(), 2 * MB);
    remove.mock.restore();
    fs.chmodSync(previous(), 0o600);
    note("there's room now");
    assert.ok(total() <= MB);
    assert.match(read(previous()), /^old/);
    assert.match(read(), /^.*INFO there's room now\n$/);
  });

  test("a folder where the log should be is left alone, with what's in it", (t) => {
    fs.mkdirSync(path.join(current(), "kept"), { recursive: true });
    t.mock.method(fs, "statSync", () => ({ size: 2 * MB })); // too large, so it would be shortened or deleted
    assert.doesNotThrow(() => setLogLimit(1));
    assert.ok(fs.existsSync(path.join(current(), "kept")));
  });

  test("nothing is added when the full file can't be moved aside", () => {
    setLogLimit(1);
    fill(current(), 0.5 * MB);
    fs.mkdirSync(path.join(previous(), "in the way"), { recursive: true });
    note("too much");
    assert.equal(size(current()), 0.5 * MB);
  });
});

describe("what's recorded", () => {
  test("errors the app reports, with their code, place and cause", (t) => {
    recording(t);
    const cause = Object.assign(new Error("connect failed"), { code: "ENETDOWN" });
    console.error("Couldn't check the network:", Object.assign(new TypeError("fetch failed", { cause }), { code: "EXAMPLE" }));
    assert.match(read(), /ERROR Couldn't check the network: TypeError \[EXAMPLE\]: fetch failed\n {4}at .*log\.test\.ts/);
    assert.match(read(), /caused by Error \[ENETDOWN\]: connect failed\n {4}at /);
  });

  test("a failed command, without what it said or was given", (t) => {
    recording(t);
    console.error("Failed:", new Error("Command failed: /usr/bin/example -x Hallway\nHallway is unknown"));
    assert.match(read(), /Command failed: \/usr\/bin\/example\n/);
    assert.doesNotMatch(read(), /Hallway/);
  });

  test("quoted text is taken out even where it's cut off or on several lines", (t) => {
    recording(t);
    for (const quote of [`"`, `'`]) console.error(`${"word ".repeat(1590)}${quote}Hallway ${"lamp ".repeat(100)}${quote}`);
    console.error("Failed:", new SyntaxError(`Unexpected token, "Hallway\nlamp" is not valid JSON`));
    console.error('Unhandled rejection:', 'Unexpected reply "Hallway\nlamp" from it');
    assert.match(read(), /Unhandled rejection: Unexpected reply "…"\n$/);
    assert.doesNotMatch(read(), /Hallway|lamp/);
    assert.match(read(), /word "…"\[cut short\]\n/);
    assert.match(read(), /Unexpected token, "…"\n/);
  });

  test("no name in quotes or in an object, however it's written", (t) => {
    recording(t);
    const N = "Hallway";
    const error = (over: object) => Object.assign(new Error("x"), over);
    const cases: [string, ...unknown[]][] = [
      [`reply "${N}" end`], [`reply '${N}' end`], [`reply “${N}” end`], [`reply ‘${N}’ end`], [`reply \`${N}\` end`],
      [`reply "a\n${N}" end`], [`reply "a\r\n\r\n${N}`], [`a 5" screen "${N}" end`],
      [`reply ${JSON.stringify(`say "${N}" now`)} end`], [`reply 'it\\'s "x" ${N}' end`], [`reply "a`, `b\n${N}" end`],
      // Every character that JavaScript, or a program showing the log, may take as the end of a line
      ...["\r", "\u2028", "\u2029", "\u0085", "\v", "\f"].flatMap((end): [string, ...unknown[]][] => [[`reply "a${end}${N}" end`], ["message", new Error(`bad "a${end}${N}" end`)]]),
      ["object", { reply: N }], ["key", { [N]: 1 }], ["list", [N]], ["map", new Map([[N, 1]])], ["inside", { e: new Error(N) }],
      ["message", new Error(`bad "a\n${N}" end`)], ["like a place", new Error(`bad "\n    at ${N} (a.ts:1:2)`)],
      ["name", error({ name: `"a\n${N}"` })], ["code", error({ code: `"a\n${N}"` })], ["cause", error({ cause: `"a\n${N}"` })], ["cause", error({ cause: { N } })],
    ];
    for (const args of cases) {
      startLog((dir = path.join(base, `log-${n++}`)));
      console.error(...args);
      assert.match(read(), /ERROR /);
      assert.ok(!read().includes(N), read());
    }
  });

  test("an error that can't be read, without causing another", (t) => {
    const printed = recording(t);
    const odd = (over: object) => Object.assign(new Error("x"), over);
    const unreadable = Object.defineProperty(new Error("x"), "message", {
      get() {
        throw new Error("no");
      },
    });
    const errors = [odd({ message: undefined }), odd({ message: { a: 1 } }), odd({ stack: {} }), odd({ name: Symbol("n") }), odd({ code: Symbol("c") }), unreadable];
    for (const e of errors) assert.doesNotThrow(() => console.error("Scan failed:", e));
    assert.equal(printed.mock.callCount(), errors.length);
    assert.equal(read().match(/ERROR Scan failed: \[an error that can't be read\]\n/g)?.length, errors.length);
    console.error(new Error("outer", { cause: unreadable }));
    assert.match(read(), /ERROR Error: outer\n[^]*caused by \[an error that can't be read\]\n$/);
  });

  test("a very long run of spaces, quickly", (t) => {
    recording(t);
    const from = Date.now();
    console.error(`a${" ".repeat(100_000)}b`);
    assert.ok(Date.now() - from < 500, `${Date.now() - from} ms`);
    assert.match(read(), /ERROR a/);
  });

  test("an uncaught error, which still stops the app as before, and an unhandled rejection", () => {
    const run = (then: string) =>
      spawnSync(process.execPath, ["--import", "tsx", "-e", `import("./server/log.ts").then((m) => { m.startLog(process.env.LOG_FOLDER); m.recordErrors(); m.recordCrashes(); setTimeout(() => { ${then} }); })`], { encoding: "utf8", env: { ...process.env, LOG_FOLDER: dir } });
    const crashed = run(`throw new Error("crashed")`);
    assert.notEqual(crashed.status, 0);
    assert.match(crashed.stderr, /crashed/);
    assert.match(read(), /ERROR Uncaught error: Error: crashed\n {4}at /);
    const rejected = run(`Promise.reject(new Error("rejected"))`);
    assert.match(rejected.stderr, /rejected/);
    assert.match(read(), /ERROR Unhandled rejection: Error: rejected\n {4}at /);
  });

  test("when the Mac sleeps and wakes", () => {
    const power = new EventEmitter();
    recordSleep(power);
    power.emit("suspend");
    power.emit("resume");
    assert.match(read(), /INFO The Mac is going to sleep\n.*INFO The Mac woke up\n$/);
  });

  test("a camera search that breaks, which still ends", async (t) => {
    recording(t);
    const create = t.mock.method(dgram, "createSocket");
    const search = onvifDiscover(1000, { address: "127.0.0.1", port: 9 });
    create.mock.calls[0]!.result!.emit("error", Object.assign(new Error("recvmsg"), { code: "ENETDOWN" }));
    assert.equal((await search).size, 0);
    assert.match(read(), /ERROR Camera search stopped early: ENETDOWN\n$/);
  });

  test("camera and Bonjour questions that can't be sent, once each, and they're still asked again", { timeout: 20_000 }, async (t) => {
    recording(t);
    const sent: string[] = [];
    const failing = (name: string) =>
      Object.assign(new EventEmitter(), {
        bind: (...args: unknown[]) => setImmediate(args.at(-1) as () => void),
        close() {},
        send(...args: unknown[]) {
          sent.push(name);
          (args.at(-1) as (e: Error) => void)(Object.assign(new Error("send ENETUNREACH 192.0.2.10"), { code: "ENETUNREACH", syscall: "send" }));
        },
      }) as unknown as dgram.Socket;
    const sockets = [failing("camera"), failing("bonjour")];
    t.mock.method(dgram, "createSocket", () => sockets.shift()!);
    // Their timers only move when told to, so nothing depends on how fast the computer is
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const count = (name: string) => sent.filter((s) => s === name).length;
    const searches = Promise.all([onvifDiscover(2000), mdnsBrowse(2000)]);
    const until = async (camera: number, bonjour: number) => {
      while (count("camera") < camera || count("bonjour") < bonjour) {
        t.signal.throwIfAborted(); // or this would keep the whole run going after the time limit
        await new Promise(setImmediate);
      }
    };
    await until(2, 1);
    t.mock.timers.tick(1000);
    await until(4, 2);
    t.mock.timers.tick(1000);
    await searches;
    assert.deepEqual([count("camera"), count("bonjour")], [4, 2]);
    assert.deepEqual(read().trim().split("\n").map((l) => l.replace(/^\S+ /, "")).sort(), ["ERROR Bonjour search had a problem: ENETUNREACH", "ERROR Camera search had a problem: ENETUNREACH"]);
  });

  test("each kind of problem in a Bonjour search once, but not garbled replies", async (t) => {
    recording(t);
    // Stands in for the real socket, so nothing is sent
    const socket = Object.assign(new EventEmitter(), { bind() {}, close() {} });
    t.mock.method(dgram, "createSocket", () => socket as unknown as dgram.Socket);
    const search = mdnsBrowse(50);
    const problem = (code: string) => Object.assign(new Error(code), { code, syscall: "recvmsg" });
    for (const code of ["ENETDOWN", "ENETDOWN", "EACCES"]) socket.emit("error", problem(code));
    socket.emit("message", Buffer.from("garbled"), { address: "192.0.2.2" });
    await search;
    assert.deepEqual(read().trim().split("\n").map((l) => l.replace(/^\S+ /, "")), ["ERROR Bonjour search had a problem: ENETDOWN", "ERROR Bonjour search had a problem: EACCES"]);
  });
});

test("addresses, names and the account's folder are taken out, and the rest is kept", () => {
  for (const [from, to] of [
    ["connect EHOSTUNREACH 192.0.2.10:80", "connect EHOSTUNREACH [IP]:80"],
    ["at 00:00:5e:00:53:01 and 0:0:5e:0:53:1", "at [MAC] and [MAC]"],
    ["privileged/00-00-5e-00-53-01.xml and 00005e005301.xml", "privileged/[MAC].xml and [MAC].xml"],
    ["from fe80::1%en0 and 2001:db8:0:0:0:0:0:1", "from [IP] and [IP]"],
    ["from ::ffff:192.0.2.10 and 64:ff9b::192.0.2.10%en0:80", "from [IP] and [IP]:80"],
    [`GET "https://example.com/path" from "Living Room TV"`, `GET "…"`],
    ["GET 'http://192.0.2.1/' from 'Living Room TV'", `GET "…"`],
    ["GET https://example.com/it's-mine failed", "GET [address] failed"],
    ["ENOENT, open '/Volumes/Example/Sam's notes.txt'", `ENOENT, open "…"`],
    ["Couldn't read what wasn't there", "Couldn't read what wasn't there"],
    ["getaddrinfo ENOTFOUND printer.example", "getaddrinfo ENOTFOUND [name]"],
    ["no answer from Living-Room.local", "no answer from [name]"],
    ["GET http://192.0.2.1/login?user=x failed", "GET [address] failed"],
    [`Unexpected token 'E', "Example TV" is not valid JSON`, `Unexpected token "…"`],
    [`${os.homedir()}/app.ts`, "~/app.ts"],
  ] as const) assert.equal(withoutPrivateDetails(from), to);
  for (const same of ["at healthCheck (node:dgram:1083:11)", "file:///Applications/Wi-Fi%20Detective.app/main.js:6027:12", "Wi-Fi Detective 0.7.0 started on macOS 26.2.0", "2027-01-01T13:38:00.000Z", "at Socket.emit (node:events:508:28)", "at async Promise.all (index 0)", "Cannot read properties of undefined", "The app couldn't say what it's doing"]) assert.equal(withoutPrivateDetails(same), same);
});

test("private details are taken out however they're written, or whatever they're next to", () => {
  for (const [secret, ...texts] of [
    ["192", "host_192.0.2.10_x", "v192.0.2.10", "192.0.2.10x", "192.0.2.0/24", "10.2.0.192.in-addr.arpa"],
    ["192-0", "ip-192-0-2-10"],
    ["db8", "at 2001:db8::5: failed", "2001:db8:0:0:1:2:3:4: failed", "addr:2001:db8::5", "[2001:db8::1]:443", "2001:db8::1:443", "x_2001:db8::1"],
    ["5e", "0000.5e00.5301", "dev_00005e005301", "0x00005e005301", "mac:00:00:5e:00:53:01:", "00-00-5E-00-53-01".toLowerCase()],
    ["Hallw", "Hallwäy-TV.local", "Sam’s-Hallway.local", "Sam's-Hallway.local:80", "Hallway TV._airplay._tcp.local", "no answer from Hallway.fritz.box"],
    ["Hallw", "queryA ENOTFOUND Hallway.example", "getHostByAddr ENOTFOUND Hallway", "rtsp://Hallway:pw@cam/1", "ws://Hallway/x", "smb://Hallway/x", "http://cam/a(b)Hallway", "Hallway@example.com"],
    ["Hallw", "/Users/Hallway/x", "file:///Users/Hallway/x", "/Volumes/Hallway Disk/x"],
    ["Hallw", "b'Hallway'", "name'Hallway'", "„Hallway“", "«Hallway»", "‹Hallway›", "’Hallway’", "”Hallway”", "″Hallway″", "＂Hallway＂", "「Hallway」", "&quot;Hallway&quot;", "&#39;Hallway&#39;"],
    [os.homedir(), `${os.homedir()}/x`, `/System/Volumes/Data${os.homedir()}/x`],
  ] as const) for (const text of texts) assert.ok(!withoutPrivateDetails(text).includes(secret), `${text} gives ${withoutPrivateDetails(text)}`);
});

test("the account's and this Mac's names can have any characters in them, but aren't looked for if they're very short", () => {
  const names = wholeNames(["Sams-Mac (2)", "j.doe+x", "[a]\\$^|{1}*?/", "Zoë"])!;
  assert.equal("at sams-mac (2), j.doe+x, [a]\\$^|{1}*?/ and Zoë, not Zoës or jxdoe+x".replace(names, "_"), "at _, _, _ and _, not Zoës or jxdoe+x");
  assert.equal(wholeNames(["", "al"]), null);
});

test("a name that starts with another is taken out whole, in either order", () => {
  for (const names of [["sam", "sam-office"], ["sam-office", "sam"]]) assert.equal("sam on sam-office".replace(wholeNames(names)!, "_"), "_ on _");
});

describe("in the app", () => {
  let server: RunningServer;
  const data = tempDir();
  before(async () => {
    resetMac();
    const vault = { encrypt: async (s: string) => s, decrypt: async (s: string) => s };
    server = await startServer({ port: 0, accessKey: null, dataDir: data, distDir: `${data}/none`, desktop: { onState() {}, onNews() {}, vault } });
  });
  after(() => server.close());
  const set = (logMegabytes: unknown) => fetch(`${server.url}/api/settings`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ logMegabytes }) });
  const saved = async () => ((await (await fetch(`${server.url}/api/state`)).json()) as AppState).settings.logMegabytes;

  test("the limit is 10 MB until it's changed, and only to a size on the list", async () => {
    assert.equal(await saved(), 10);
    for (const mb of LOG_MEGABYTES) {
      assert.equal((await set(mb)).status, 200);
      assert.equal(await saved(), mb);
    }
    for (const bad of [0, -1, 1000, "5", null, true]) assert.equal((await set(bad)).status, 400, String(bad));
    assert.equal(await saved(), 50);
  });

  test("browser mode keeps no log, so it refuses the setting", async () => {
    const { desktop } = live;
    live.desktop = null;
    try {
      assert.equal((await set(1)).status, 400);
    } finally {
      live.desktop = desktop;
    }
  });

  test("a scan that fails leaves its steps and the reason", async (t) => {
    recording(t);
    process.env.FAKE_VPN = "default";
    t.after(resetMac);
    assert.ok(server.startScan());
    while (live.scanning) await new Promise((r) => setTimeout(r, 10));
    const lines = read().split("\n").filter((l) => / (INFO|ERROR) /.test(l)).map((l) => l.replace(/^\S+ /, ""));
    assert.deepEqual(lines.slice(0, 2), ["INFO Scan started", "INFO Scan: start"]);
    assert.match(lines.at(-2)!, /^INFO Scan stopped after \d+ s$/);
    assert.match(lines.at(-1)!, /^ERROR scan failed: .*VPN/);
  });
});
