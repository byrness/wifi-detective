import type { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { privateFolder } from "./db.ts";
import { LOG_MEGABYTES } from "../shared/types.ts";

/**
 * A log of what went wrong, so a problem can be looked into afterwards. Only the Mac app keeps one: browser mode prints
 * to the terminal. It never leaves this Mac, and addresses and names are taken out before anything is written.
 *
 * It can't outgrow its limit. There are two files, each allowed half of it. When one more entry wouldn't fit, the older
 * file is replaced by the newer one, and a new one is started. If that fails, the entry isn't written.
 */

const MB = 1_000_000; // as Finder counts them
/** Far more than any real entry, so one can't push out everything else */
const LONGEST_ENTRY = 8_000;

let folder: string | null = null;
let limit: number | null = null;
/** Ordinary entries that wouldn't fit before the limit was known */
let waiting = "";

const current = () => path.join(folder!, "wifi-detective.log");
const previous = () => path.join(folder!, "wifi-detective.previous.log");
const sizeOf = (file: string) => fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0;

/**
 * The most one file may hold. The limit is a setting, so it isn't known until the database is open. Until then, neither
 * file may grow past the larger one, which was within the limit, or half of the smallest limit there is.
 */
const roomPerFile = () => limit ?? Math.max((LOG_MEGABYTES[0] * MB) / 2, sizeOf(current()), sizeOf(previous()));

/** Starts the log, or moves it. Nothing is written anywhere until this is called. */
export function startLog(to: string) {
  folder = to;
  limit = null;
  waiting = "";
}

/** The log file, for showing in Finder. */
export const logFile = () => folder && current();

/** The newest whole entries that fit. Only an entry's first line starts without a space. */
function newest(log: Buffer, bytes: number): Buffer {
  if (log.length <= bytes) return log;
  const end = log.subarray(-bytes - 1); // with the byte before, which shows whether an entry starts right at the cut
  let at = end.indexOf("\n");
  while (at >= 0 && end[at + 1] === 0x20) at = end.indexOf("\n", at + 1);
  return end.subarray(Math.max(at, 0) + 1);
}

const tooLarge = (file: string) => limit !== null && sizeOf(file) > limit;

/** Cuts a file that's over its share of the limit down to its newest lines, or deletes it if that fails. */
function shorten(file: string) {
  try {
    if (!tooLarge(file)) return;
  } catch {
    return; // it can't be read, so nothing is added to it either
  }
  try {
    fs.writeFileSync(file, newest(fs.readFileSync(file), limit!));
  } catch {
    try {
      fs.rmSync(file, { force: true });
    } catch {
      /* nor deleted, such as in a folder that can't be changed. Nothing is added until it can be */
    }
  }
}

/** Sets the most both files may take up together, and cuts them down now if they're over it. */
export function setLogLimit(megabytes: number) {
  const each = Math.floor((megabytes * MB) / 2);
  if (!folder || each === limit) return;
  limit = each;
  shorten(current());
  shorten(previous());
  if (waiting) append("");
}

/** Cut before private details are looked for, which is slow in a very long text, and between words, so no address is left half there */
const clean = (text: string) =>
  text.length <= LONGEST_ENTRY ? withoutPrivateDetails(text) : `${withoutPrivateDetails(text.slice(0, LONGEST_ENTRY).replace(/\S+$/, ""))}[cut short]`;

/** Whether the current file has room for this. Throws if its size can't be read. */
const fits = (text: string) => sizeOf(current()) + Buffer.byteLength(text) <= roomPerFile();

/**
 * Adds what was waiting, then this, making room first if it's needed. An entry that can wait does so until the limit is
 * known, rather than lose the older file for it. A log that can't be written never causes a problem itself.
 */
function append(entry: string, canWait = false) {
  let text = waiting + entry;
  waiting = "";
  try {
    privateFolder(folder!);
    for (const file of [current(), previous()]) {
      shorten(file); // in case it couldn't be before
      if (tooLarge(file)) return;
    }
    text = newest(Buffer.from(text), roomPerFile()).toString();
    if (!fits(text)) {
      if (canWait && limit === null) return void (waiting = text);
      fs.renameSync(current(), previous());
    }
    fs.appendFileSync(current(), text, { mode: 0o600 });
  } catch {
    /* such as a full disk, or a folder that can't be read */
  }
}

/** Writes at once, so the entry is there even if the app is about to stop. */
function write(kind: "ERROR" | "INFO", text: string) {
  if (!folder) return;
  append(`${new Date().toISOString()} ${kind} ${clean(text).trimEnd().replaceAll("\n", "\n    ")}\n`, kind === "INFO");
}

/** Records something ordinary that helps explain a later error. Never include a name or an address. */
export const note = (text: string) => write("INFO", text);

const HOME = os.homedir();
/** Matches any of these names as whole words. Not a very short one, which could be part of anything. */
export function wholeNames(names: string[]): RegExp | null {
  const longestFirst = names.filter((name) => name.length > 2).sort((a, b) => b.length - a.length); // one can start with another
  const escaped = longestFirst.map((name) => name.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&"));
  return escaped.length ? new RegExp(`(?<![\\p{L}\\d])(?:${escaped.join("|")})(?![\\p{L}\\d])`, "giu") : null;
}
/** The account's name and this Mac's own */
const OWN = wholeNames([path.basename(HOME), os.hostname().replace(/\..*/, "")]);

/**
 * Takes out what could identify someone's network or devices. It takes out too much rather than too little, but it can't
 * know a name that's written like any other word.
 */
export function withoutPrivateDetails(text: string): string {
  const safe = text
    // Everything after a quotation mark on its line. Pairs can't be told apart reliably: a device's name can have quotes in
    // it, and its end can be cut off. First, because an address could take the mark with it. An apostrophe isn't one
    .replace(/(?:["“”„‟‘‚‛`«»‹›″′＂＇「」『』]|&(?:quot|apos|#0*3[49]|#x2[27]);|(?<!\p{L})['’]|['’](?!(?:t|s|re|ve|ll|d|m)(?!\p{L})))[^\n]*/giu, '"…"')
    .replaceAll(HOME, "~")
    .replaceAll(encodeURI(HOME), "~")
    .replace(/\/Users\/[^/\s)]+/gi, "~")
    .replace(/\/Volumes\/[^/\n]+/gi, "/Volumes/[name]")
    .replace(/\b(?!file:)[a-z][a-z\d+.-]*:\/\/\S+/gi, "[address]")
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}/gi, "[address]")
    .replace(/\b((?:getaddrinfo|getHostByAddr|query[A-Z]\w*) \w+) \S+/g, "$1 [name]")
    .replace(/^.*\._(?:tcp|udp)\b\S*/gm, "[name]") // a Bonjour name, which can have spaces
    .replace(/(?<![\da-f:])[\da-f]{1,2}(?::[\da-f]{1,2}){5}(?![\da-f]|:[\da-f])/gi, "[MAC]")
    .replace(/(?<![\da-f])(?:[\da-f]{1,2}(?:-[\da-f]{1,2}){5}|[\da-f]{4}\.[\da-f]{4}\.[\da-f]{4}|[\da-f]{12})(?![\da-f])/gi, "[MAC]")
    // IPv6, which has "::" or more colons than a time or a place in the code. It can end with an IPv4 address
    .replace(/(?<![\da-f:])[\da-f:]*(?:::|(?::[\da-f]{1,4}){4})[\da-f:]*(?:(?:\.\d{1,3}){3})?(?:%\w+)?/gi, "[IP]")
    .replace(/(?<!\d)\d{1,3}(?:([.-])\d{1,3})(?:\1\d{1,3}){2}(?!\d)/g, "[IP]")
    .replace(/(?<![^\s/:()[\],;=])[^\s/:()[\],;=]+\.(?:local|lan|home|internal|localdomain|localnet|intranet|corp|box|arpa)(?![\p{L}\d])/giu, "[name]");
  return OWN ? safe.replace(OWN, "[name]") : safe;
}

/** On one line, whichever character ends its lines, so quoted text that runs over several is still found */
const oneLine = (text: string) => text.replace(/[\s\u0085]+/g, (space) => (/[\n\r\v\f\u0085\u2028\u2029]/.test(space) ? " " : space));

/**
 * What an error says and where it came from. A failed command's own words are left out, because they can name anything,
 * and so is what's in any other object. Any part of an error can be something unexpected, which mustn't cause another.
 */
function describe(e: unknown, depth = 0): string {
  try {
    return describeParts(e, depth);
  } catch {
    return "[an error that can't be read]";
  }
}

function describeParts(e: unknown, depth: number): string {
  if (!(e instanceof Error)) return typeof e === "object" && e ? "[object]" : oneLine(String(e));
  const { code } = e as NodeJS.ErrnoException;
  const message = oneLine(e.message.replace(/^(Command failed: \S+)[\s\S]*/, "$1"));
  // The stack starts with the message, which could have a line that looks like a place
  const stack = e.stack ?? "";
  const places = stack.slice(stack.includes(e.message) ? stack.indexOf(e.message) + e.message.length : 0).split("\n");
  const from = places.filter((line) => /^\s+at .*(?::\d+:\d+\)?|\(<anonymous>\))$/.test(line)).map((line) => line.trim());
  const cause = e.cause !== undefined && depth < 3 ? [`caused by ${describe(e.cause, depth + 1)}`] : [];
  return [oneLine(`${e.name}${code ? ` [${code}]` : ""}: ${message}`), ...from, ...cause].join("\n");
}

/** Also records everything the app reports with console.error. Gives a function that stops it. */
export function recordErrors(): () => void {
  const print = console.error;
  console.error = (...args: unknown[]) => {
    print(...args);
    write("ERROR", args.map((a) => describe(a)).join(" "));
  };
  return () => void (console.error = print);
}

/** Records what stops or disturbs the app. It only watches crashes, so Electron still tells the person about one. */
export function recordCrashes(app: Pick<EventEmitter, "on"> = process) {
  app.on("uncaughtExceptionMonitor", (e: unknown) => write("ERROR", `Uncaught error: ${describe(e)}`));
  // Electron only prints a warning for these and carries on, so they never reach the event above. A listener replaces the
  // warning, so print it here
  app.on("unhandledRejection", (e: unknown) => console.error("Unhandled rejection:", e));
}

/** Records when the Mac sleeps and wakes, which breaks connections that were open. */
export function recordSleep(power: Pick<EventEmitter, "on">) {
  power.on("suspend", () => note("The Mac is going to sleep"));
  power.on("resume", () => note("The Mac woke up"));
}
