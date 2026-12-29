import type { DeviceLink, InternetPort, RouterNote } from "../../shared/types.ts";
import type { PageReader, RouterClient } from "../net/router-client.ts";

/**
 * Support for one kind of router. Everything specific to it (its pages, wording and quirks) stays in its adapter, and
 * the rest of the app only sees the types in shared/types.ts. CONTRIBUTING.md explains how to add one.
 */
export interface RouterAdapter {
  /** The routers it covers, for people to read, such as "AT&T BGW320" */
  name: string;

  /**
   * The router's model if this adapter supports it, or null. This runs on every network that's scanned, so ask for as
   * little as possible, and be strict: a router that only looks similar should get null.
   */
  detect(router: RouterClient): Promise<string | null>;

  /**
   * How each connected device is linked, by MAC address. Leave out devices that aren't connected now. Null means the
   * list couldn't be read or understood, which is different from an empty one.
   */
  readDevices?(router: PageReader): Promise<Map<string, DeviceLink> | null>;

  /** For a router that says how its line to the internet provider is doing. Used by the slowdown check, not by scans. */
  line?: RouterLine;

  /**
   * For a router that only answers after signing in. People choose whether to save a password, and only the Mac app can.
   * With one, readDevices gets a client that's signed in. Without one it isn't called, so set estimate too.
   */
  signIn?: RouterSignIn;

  /**
   * For a router that doesn't share signal: have the app estimate each connection from how the device replies to this
   * Mac. The app does the measuring, so leave readDevices out unless there's signIn. Add a note saying why it's only an
   * estimate.
   */
  estimate?: boolean;

  /**
   * Anything people should know when they look at the results. Leave it out if they speak for themselves. When estimate
   * is set, it's only shown with estimates.
   */
  note?: RouterNote;
}

export interface RouterLine {
  /** Who runs the line, as people know them, such as "AT&T". Null if the router works with any provider */
  provider: string | null;
  /**
   * How the line is now, or null if the page couldn't be read or understood. It's read before and after replies are
   * timed, so it must be quick, and must work without signing in.
   */
  read(router: RouterClient): Promise<LineReading | null>;
  /** For a router that counts the data going over the line. Used for the data usage chart. The same rules apply. */
  readTraffic?(router: RouterClient): Promise<Traffic | null>;
}

/** Totals since the router started, in bytes */
export interface Traffic {
  received: number;
  sent: number;
  /** How long the router has been on, which shows whether it restarted since the last reading. Null if it doesn't say */
  uptimeSeconds: number | null;
}

export interface LineReading {
  up: boolean;
  /**
   * Errors counted since the router started, or null if it doesn't say. Leave out dropped packets: routers drop some on
   * purpose when the line is full, so they don't mean it's faulty.
   */
  errors: number | null;
  /** For a router that can have more than one connection: each of its internet ports */
  ports?: InternetPort[];
}

export interface RouterLogin {
  username: string;
  password: string;
}

export interface RouterSignIn {
  /** Which of the models detect returns can sign in */
  models: RegExp;
  /** The router's HTTPS port. Passwords are never sent any other way */
  port: number;
  /**
   * Signs in once, and returns the headers that later requests need. Throw a SignInError if it doesn't work, marked
   * final if trying again could lock the person out or can't help, and unclear if the router may have signed in anyway.
   */
  open(router: SignInClient, login: RouterLogin): Promise<Record<string, string>>;
  /** Anything the router expects on every request, for signing out when `open` failed before it could say */
  headers?: Record<string, string>;
  /** The page that ends the session. The app always asks for it, unless the router clearly refused to sign in */
  signOutPath: string;
  /** What to do when nothing answers at the secure address, for people to read */
  noSecureAddress: string;
}

/** Only for signing in. It reaches the router being scanned, over HTTPS, once its certificate has been checked. */
export interface SignInClient {
  /** The reply, or null if it wasn't a whole page */
  post(path: string, form: Record<string, string>, headers?: Record<string, string>): Promise<string | null>;
}
