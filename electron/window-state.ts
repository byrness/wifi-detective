import fs from "node:fs";
import path from "node:path";
import { app, screen, type BrowserWindow, type Rectangle } from "electron";

const file = () => path.join(app.getPath("userData"), "window.json");
const DEFAULT = { width: 1280, height: 860 };

/** The window's last size and position, unless that spot is no longer on a connected display. */
export function savedBounds(): Partial<Rectangle> {
  try {
    const { x, y, width, height } = JSON.parse(fs.readFileSync(file(), "utf8")) as Rectangle;
    if (![x, y, width, height].every(Number.isInteger)) return DEFAULT;
    const visible = screen.getAllDisplays().some(({ workArea: a }) => x < a.x + a.width - 100 && x + width > a.x + 100 && y >= a.y && y < a.y + a.height - 50);
    return visible ? { x, y, width, height } : { width, height };
  } catch {
    return DEFAULT; // first launch, or an unreadable file
  }
}

export function saveBounds(win: BrowserWindow) {
  try {
    fs.writeFileSync(file(), JSON.stringify(win.getNormalBounds()));
  } catch (e) {
    console.error("Couldn't save the window position:", e);
  }
}
