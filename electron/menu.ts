import { app, Menu, shell } from "electron";

export function setMenu(onScan: () => void) {
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      { role: "appMenu" },
      {
        label: "File",
        submenu: [{ label: "Scan Network", accelerator: "CmdOrCtrl+R", click: onScan }, { type: "separator" }, { role: "close" }],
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
        submenu: [{ label: "Wi-Fi Detective on GitHub", click: () => void shell.openExternal("https://github.com/byrness/wifi-detective") }],
      },
    ]),
  );
}
