// Takes the README's screenshots from the demo, which has only made-up data. Run `pnpm demo` first, then
// `pnpm screenshots`. Never point this at a server with real scans: a screenshot is a map of that network.
import { app, BrowserWindow } from "electron";
import fs from "node:fs";
import path from "node:path";

const URL = process.env.DEMO_URL ?? "http://127.0.0.1:4550";
const OUT = path.resolve(import.meta.dirname, "..", "docs", "screenshots");
const WIDTH = 1280;

/** Each page, with what to do on it before the picture is taken */
const SHOTS = [
  { name: "overview", hash: "overview", height: 940 },
  { name: "findings", hash: "findings", height: 720 },
  { name: "devices", hash: "devices", height: 1000 },
  { name: "device", hash: "devices", height: 1000, click: "office-printer" },
  { name: "camera", hash: "devices", height: 1000, click: "device-5316" },
  { name: "deep-scan", hash: "devices", height: 1000, click: "office-printer", scroll: "Deep scan" },
  { name: "health", hash: "health", height: 1580 },
  { name: "slowdown", hash: "health", height: 610, scroll: "slowdown" },
  { name: "usage", hash: "health", height: 660, range: "7 days", scroll: "Data usage" },
  { name: "networks", hash: "settings", height: 820 },
];

app.commandLine.appendSwitch("force-device-scale-factor", "2");
app.dock?.hide();

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// These run inside the page, so they can only use their arguments and what the page has

function setTheme(theme) {
  localStorage.setItem("theme", theme);
}

function clickButton(text) {
  [...document.querySelectorAll("button")].find((b) => b.textContent.includes(text))?.click();
}

function chooseRange(heading, range) {
  const section = [...document.querySelectorAll("h2")].find((h) => h.textContent.includes(heading))?.closest("section");
  section?.querySelectorAll("button").forEach((b) => b.textContent === range && b.click());
}

function scrollToHeading(text) {
  const h = [...document.querySelectorAll("h2, h3")].find((h) => h.textContent.includes(text));
  let box = h?.parentElement;
  while (box && !/auto|scroll/.test(getComputedStyle(box).overflowY)) box = box.parentElement;
  // Leave room for the header, which stays at the top of a panel and of the page
  if (box) box.scrollTop += h.getBoundingClientRect().top - box.getBoundingClientRect().top - 110;
  else if (h) window.scrollBy(0, h.getBoundingClientRect().top - 95);
}

app.whenReady().then(async () => {
  const state = await fetch(`${URL}/api/state`).then((r) => r.json());
  // Refuse anything but the demo: its home network uses a documentation address range
  if (!state.lastScan?.network.cidr.startsWith("192.0.2.")) throw new Error(`${URL} isn't the demo. Run pnpm demo first.`);
  fs.mkdirSync(OUT, { recursive: true });

  const win = new BrowserWindow({ width: WIDTH, height: 900, show: false, paintWhenInitiallyHidden: true, webPreferences: { sandbox: true } });
  const { debugger: devtools } = win.webContents;
  devtools.attach();
  /** Runs one of the functions above in the page. Its arguments are sent as data, never pasted into the code. */
  const run = async (fn, ...args) => {
    const { result: page } = await devtools.sendCommand("Runtime.evaluate", { expression: "globalThis" });
    const { exceptionDetails: problem } = await devtools.sendCommand("Runtime.callFunctionOn", {
      functionDeclaration: fn.toString(),
      objectId: page.objectId,
      arguments: args.map((value) => ({ value })),
    });
    if (problem) throw new Error(problem.exception?.description ?? problem.text);
  };
  for (const theme of ["light", "dark"]) {
    await win.loadURL(`${URL}/#overview`);
    await run(setTheme, theme);
    for (const shot of SHOTS) {
      win.setContentSize(WIDTH, shot.height);
      // A query string makes every picture a fresh page load, so the theme applies and nothing is left open
      await win.loadURL(`${URL}/?shot=${shot.name}-${theme}#${shot.hash}`);
      await wait(800);
      if (shot.click) {
        await run(clickButton, shot.click);
        await wait(500);
      }
      if (shot.range) {
        await run(chooseRange, shot.scroll, shot.range);
        await wait(500);
      }
      if (shot.scroll) {
        await run(scrollToHeading, shot.scroll);
        await wait(300);
      }
      // A hidden window can hand back the picture from before the last change, so ask for a new one first
      win.webContents.invalidate();
      await win.webContents.capturePage();
      await wait(200);
      const image = await win.webContents.capturePage();
      const file = path.join(OUT, `${shot.name}-${theme}.png`);
      fs.writeFileSync(file, image.toPNG());
      console.log(`  ${path.relative(process.cwd(), file)}`);
    }
  }
  app.quit();
}).catch((e) => {
  console.error(e.message);
  app.exit(1);
});
