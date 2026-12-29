// Opens every page of the demo and every device on it, and fails if anything goes wrong in the browser: an error, a
// warning from React, something the page's security policy blocked, or a page that comes up blank. Run it with
// `pnpm check:dashboard`. The pages come from the dashboard's own list, so a new one is checked too.
import { app, BrowserWindow } from "electron";
import { spawn } from "node:child_process";
import path from "node:path";
import { VIEWS } from "../client/src/views.ts";

const ROOT = path.resolve(import.meta.dirname, "..");
const LIMIT_MS = 90_000;

app.dock?.hide();
const problems = new Set();
let at = "starting";

const demo = spawn(path.join(ROOT, "node_modules/.bin/tsx"), ["server/demo.ts"], { cwd: ROOT, env: { ...process.env, PORT: "0" }, stdio: ["ignore", "pipe", "inherit"] });
const demoUrl = new Promise((resolve, reject) => {
  let said = "";
  demo.stdout.on("data", (chunk) => {
    said += chunk;
    const url = said.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
    if (url) resolve(url);
  });
  demo.on("exit", () => reject(new Error(`The demo stopped: ${said}`)));
});

function finish(code) {
  demo.removeAllListeners("exit");
  demo.once("exit", () => app.exit(code));
  demo.kill();
}

// These run inside the page

const textLength = () => document.getElementById("root").innerText.trim().length;
const panelOpen = () => !!document.querySelector("[role=dialog]");
const goTo = (view) => void (location.hash = view);
function openDevice(name) {
  const button = [...document.querySelectorAll("main button")].find((b) => b.textContent.includes(name));
  button?.click();
  return !!button;
}

async function check() {
  const url = await demoUrl;
  const win = new BrowserWindow({ width: 1280, height: 900, show: false, webPreferences: { sandbox: true } });
  const { debugger: devtools } = win.webContents;
  devtools.attach();
  const note = (text) => problems.add(`${at}: ${String(text).split("\n").slice(0, 3).join(" ").slice(0, 300)}`);
  devtools.on("message", (_event, method, p) => {
    if (method === "Runtime.exceptionThrown") note(p.exceptionDetails.exception?.description ?? p.exceptionDetails.text);
    if (method === "Runtime.consoleAPICalled" && ["error", "warning", "assert"].includes(p.type)) note(p.args.map((a) => a.value ?? a.description).join(" "));
    if (method === "Log.entryAdded" && p.entry.level === "error") note(p.entry.text);
  });
  // Waits forever if there's no page yet
  await win.loadURL("about:blank");
  await devtools.sendCommand("Runtime.enable");
  await devtools.sendCommand("Log.enable");

  /** Runs one of the functions above in the page. Its arguments are sent as data, never pasted into the code. */
  const run = async (fn, ...args) => {
    const { result: page } = await devtools.sendCommand("Runtime.evaluate", { expression: "globalThis" });
    const { result, exceptionDetails } = await devtools.sendCommand("Runtime.callFunctionOn", {
      functionDeclaration: fn.toString(),
      objectId: page.objectId,
      arguments: args.map((value) => ({ value })),
      returnByValue: true,
    });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  };
  const until = async (fn, ms = 3000) => {
    for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 25))) if (await run(fn)) return true;
    return false;
  };
  // A real key press, because the browser itself closes the panel
  const pressEscape = async () => {
    for (const type of ["rawKeyDown", "keyUp"]) await devtools.sendCommand("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  };
  const hasContent = async () => {
    await until(`() => (${textLength})() > 200`);
    if (!((await run(textLength)) > 200)) note("the page is blank");
  };

  for (const [view] of VIEWS) {
    at = view;
    await win.loadURL(`${url}/?page=${view}#${view}`);
    await hasContent();
    await new Promise((r) => setTimeout(r, 300)); // for anything it does just after it appears
  }
  // Moving between pages without loading them again runs different code
  for (const [view] of [...VIEWS, ...VIEWS].reverse()) {
    at = `going to ${view}`;
    await run(goTo, view);
    await new Promise((r) => setTimeout(r, 100));
    await hasContent();
  }

  await run(goTo, "devices");
  const state = await (await fetch(`${url}/api/state`)).json();
  const devices = state.lastScan.devices.filter((d) => d.nickname ?? d.hostname);
  if (devices.length < 5) problems.add("The demo has too few devices for this to mean much");
  for (const d of devices) {
    const name = d.nickname ?? d.hostname;
    at = `the panel for ${name}`;
    if (!(await run(openDevice, name)) || !(await until(panelOpen))) {
      note("it didn't open");
      continue;
    }
    await new Promise((r) => setTimeout(r, 100));
    await pressEscape();
    if (!(await until(`() => !(${panelOpen})()`))) note("it didn't close");
  }
  await hasContent();
  return `${VIEWS.length} pages and ${devices.length} devices`;
}

const late = setTimeout(() => {
  console.error(`FAILED: still ${at} after ${LIMIT_MS / 1000} seconds`);
  finish(1);
}, LIMIT_MS);
app
  .whenReady()
  .then(check)
  .then((checked) => {
    for (const p of problems) console.error(`FAILED: ${p}`);
    if (!problems.size) console.log(`ok: ${checked}, with no errors`);
    finish(problems.size ? 1 : 0);
  })
  .catch((e) => {
    console.error(`FAILED: ${at}:`, e);
    finish(1);
  })
  .finally(() => clearTimeout(late));
