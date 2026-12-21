import fs from "node:fs";
import path from "node:path";

/**
 * Writes the license notices that have to travel with the packaged app. Fails the build if a package has no
 * license text, so a new dependency can't be shipped without one.
 */
const root = path.resolve(import.meta.dirname, "..");
const out = path.join(root, "dist-electron", "licenses");

// Compiled into the dashboard, so they ship even though they're only needed at build time
const IN_DASHBOARD = ["react", "react-dom", "lucide-react", "tailwindcss", "@fontsource-variable/inter", "@fontsource-variable/lexend"];

const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));

/** The folder Node would load a package from, starting at the package that needs it. */
function find(name, from) {
  for (let dir = from; ; dir = path.dirname(dir)) {
    const candidate = path.join(dir, "node_modules", name);
    if (fs.existsSync(path.join(candidate, "package.json"))) return fs.realpathSync(candidate);
    if (dir === path.dirname(dir)) throw new Error(`Can't find the package ${name}`);
  }
}

const found = new Map();
function add(name, from) {
  const dir = find(name, from);
  const pkg = readJson(path.join(dir, "package.json"));
  const id = `${pkg.name} ${pkg.version}`;
  if (found.has(id)) return;
  const files = fs.readdirSync(dir).filter((f) => /^(licen[cs]e|copying|notice)/i.test(f));
  let text = files.map((f) => fs.readFileSync(path.join(dir, f), "utf8").trim()).join("\n\n");
  if (!text) {
    // Some packages only have the license in their README
    const readme = fs.readdirSync(dir).find((f) => /^readme/i.test(f));
    text = readme ? (fs.readFileSync(path.join(dir, readme), "utf8").match(/^#+\s*licen[cs]e[\s\S]*/im)?.[0].trim() ?? "") : "";
  }
  if (!text) throw new Error(`${id} has no license text`);
  found.set(id, { license: pkg.license ?? "see below", text });
  for (const dep of Object.keys(pkg.dependencies ?? {})) add(dep, dir);
}
for (const name of [...Object.keys(readJson(path.join(root, "package.json")).dependencies), ...IN_DASHBOARD]) add(name, root);

const electron = find("electron", root);
const line = "-".repeat(80);
const sections = [...found].sort(([a], [b]) => a.localeCompare(b)).map(([id, { license, text }]) => `${line}\n${id} (${license})\n${line}\n\n${text}\n`);
sections.unshift(`${line}\nElectron ${readJson(path.join(electron, "package.json")).version} (MIT)\n${line}\n\n${fs.readFileSync(path.join(electron, "LICENSE"), "utf8").trim()}\n`);

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
fs.copyFileSync(path.join(root, "LICENSE"), path.join(out, "LICENSE.txt"));
fs.writeFileSync(
  path.join(out, "THIRD-PARTY-NOTICES.txt"),
  `Wi-Fi Detective includes the software below. Chromium and its components, which are part of Electron, are listed in\nLICENSES.chromium.html, one folder up.\n\n${sections.join("\n")}`,
);
console.log(`Collected ${found.size} package licenses, plus Electron`);
