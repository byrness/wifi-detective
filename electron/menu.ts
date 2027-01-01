import path from "node:path";
import { app, Menu, shell } from "electron";

const licenses = app.isPackaged ? path.join(process.resourcesPath, "licenses") : path.join(import.meta.dirname, "licenses");

interface Actions {
  scan: () => void;
  /** Missing when it's run from source, which can't update itself */
  checkForUpdates?: () => void;
  showLog: () => void;
}

export function setMenu({ scan, checkForUpdates, showLog }: Actions) {
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        role: "appMenu",
        // The standard menu, with one item added
        submenu: [
          { role: "about" },
          ...(checkForUpdates ? [{ label: "Check for Updates…", click: checkForUpdates }] : []),
          { type: "separator" },
          { role: "services" },
          { type: "separator" },
          { role: "hide" },
          { role: "hideOthers" },
          { role: "unhide" },
          { type: "separator" },
          { role: "quit" },
        ],
      },
      {
        label: "File",
        submenu: [{ label: "Scan Network", accelerator: "CmdOrCtrl+R", click: scan }, { type: "separator" }, { role: "close" }],
      },
      { role: "editMenu" },
      {
        label: "View",
        submenu: [
          { role: "resetZoom" },
          { role: "zoomIn" },
          { role: "zoomOut" },
          { type: "separator" },
          { role: "togglefullscreen" },
          ...(app.isPackaged ? [] : ([{ role: "toggleDevTools" }] as const)),
        ],
      },
      { role: "windowMenu" },
      {
        role: "help",
        submenu: [
          { label: "Wi-Fi Detective on GitHub", click: () => void shell.openExternal("https://github.com/byrness/wifi-detective") },
          { label: "Show Error Log", click: showLog },
          { label: "Third-Party Licenses", click: () => void shell.openPath(path.join(licenses, "THIRD-PARTY-NOTICES.txt")) },
        ],
      },
    ]),
  );
}
