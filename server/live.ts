import type { Response } from "express";
import { canSaveLogins, routerLogins, type Vault } from "./router-logins.ts";
import { signInAdapter } from "./routers/index.ts";
import { toolStatus } from "./scanner/nmap.ts";
import { wifiNameStatus } from "./scanner/wifi-name.ts";
import type { News } from "./schedule.ts";
import { store } from "./store.ts";
import type { Updater } from "./updates.ts";
import type { AppState, DeepScanStatus, Problem, ScanProgress, UpdateStatus } from "../shared/types.ts";

export interface DesktopHooks {
  onState: (state: AppState) => void;
  onNews: (news: News) => void;
  /** Encrypts router passwords with a key from the Keychain */
  vault: Vault;
  /** Missing when it's run from source, which can't update itself */
  updater?: Updater;
}

/** What the server is doing now. Everything that lasts is in the database. */
export const live = {
  /** Made-up data only, so nothing may scan or read the real network */
  demo: false,
  scanning: false,
  progress: null as ScanProgress | null,
  deep: null as DeepScanStatus | null,
  /** The Health page's tests never run at the same time as a scan: each would spoil the other */
  healthTest: null as AppState["healthTest"],
  networkBlocked: false,
  closing: false,
  /** Set in the Mac app, which shows notifications and the menu bar item */
  desktop: null as DesktopHooks | null,
  notificationProblem: null as string | null,
  /** Set in the installed Mac app */
  update: null as UpdateStatus | null,
};

export const busy = () => live.scanning || !!live.deep || !!live.healthTest;
export const BUSY = { error: "A scan or another test is already running" };

/** Every open dashboard */
export const clients = new Set<Response>();

export function broadcast(event: string, data: unknown) {
  const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const c of clients) c.write(msg);
}

/** Shows something that went wrong in every open dashboard. */
export const reportProblem = (problem: Problem) => broadcast("problem", problem);

/** Tells every open dashboard, and the Mac app's menu bar item, that something changed. */
export function publishState() {
  const state = appState();
  broadcast("state", state);
  live.desktop?.onState(state);
}

export function appState(): AppState {
  const { scanning, healthTest, networkBlocked, progress, deep, demo, desktop, notificationProblem, update } = live;
  return {
    scanning,
    healthTest,
    networkBlocked,
    progress,
    lastScan: store.lastScan,
    history: store.history,
    knownDeviceCount: Object.keys(store.known).length,
    deepScan: deep,
    deepResults: store.deepResults,
    // The demo describes a made-up computer, not this one
    tools: demo ? { nmap: { installed: true, version: "7.95", path: null }, brew: true, checkedAt: new Date().toISOString() } : toolStatus(),
    privilegedRequests: store.privilegedRequests,
    privilegedResults: store.privilegedResults,
    dhcp: store.dhcp,
    networkCheckRequest: store.networkCheckRequest,
    networks: store.networks.map((n) => (signInAdapter(n.routerModel) ? { ...n, routerSignIn: routerLogins.status(n.id) } : n)),
    currentNetworkId: store.currentNetworkId,
    connection: store.connection,
    settings: store.settings,
    wifiName: wifiNameStatus(),
    canSaveLogins: canSaveLogins(),
    desktop: desktop && { notificationProblem, update },
  };
}
