import dgram from "node:dgram";
import { randomUUID } from "node:crypto";
import { noteProblems, udpQuery } from "./udp.ts";

/**
 * ONVIF is the standard most IP cameras share. A camera says it's there, with its name and model, to anyone who asks the
 * network, without a password. Only that question is ever sent: nothing signs in or asks for video.
 */

export interface OnvifDevice {
  /** It says it sends video. Door locks and alarms can use ONVIF too */
  video: boolean;
  name?: string;
  model?: string;
}

const PORT = 3702;

/** Asks for one type of device. Naming the type keeps computers and printers, which use the same port, from answering. */
const question = (type: "video" | "device") =>
  Buffer.from(
    `<?xml version="1.0" encoding="UTF-8"?><e:Envelope xmlns:e="http://www.w3.org/2003/05/soap-envelope" xmlns:w="http://schemas.xmlsoap.org/ws/2004/08/addressing" xmlns:d="http://schemas.xmlsoap.org/ws/2005/04/discovery" xmlns:t="${
      type === "video" ? "http://www.onvif.org/ver10/network/wsdl" : "http://www.onvif.org/ver10/device/wsdl"
    }"><e:Header><w:MessageID>uuid:${randomUUID()}</w:MessageID><w:To>urn:schemas-xmlsoap-org:ws:2005:04:discovery</w:To><w:Action>http://schemas.xmlsoap.org/ws/2005/04/discovery/Probe</w:Action></e:Header><e:Body><d:Probe><d:Types>t:${
      type === "video" ? "NetworkVideoTransmitter" : "Device"
    }</d:Types></d:Probe></e:Body></e:Envelope>`,
  );

const text = (xml: string, tag: string) => xml.match(new RegExp(`<(?:[\\w.-]+:)?${tag}(?:\\s[^<>]*)?>([^<]*)<`))?.[1]?.trim() ?? "";

/** What a device's answer says about it, or null if it isn't an answer from an ONVIF device. */
export function parseOnvif(xml: string): OnvifDevice | null {
  if (!/<(?:[\w.-]+:)?ProbeMatch[\s>]/.test(xml)) return null;
  const types = text(xml, "Types");
  const facts = text(xml, "Scopes")
    .split(/\s+/)
    .flatMap((s) => s.match(/^onvif:\/\/www\.onvif\.org\/(.+)$/i)?.[1] ?? []);
  const video = /(?:^|[\s:])NetworkVideoTransmitter(?:\s|$)/.test(types) || facts.some((s) => /^(type\/(video_encoder|NetworkVideoTransmitter)|Profile\/Streaming)\/?$/i.test(s));
  if (!video && !facts.length) return null;
  const fact = (key: string) => {
    const value = facts.find((s) => s.toLowerCase().startsWith(`${key}/`))?.slice(key.length + 1);
    if (!value) return undefined;
    let plain = value;
    try {
      plain = decodeURIComponent(value);
    } catch {
      /* not encoded properly, so shown as it came */
    }
    return plain.replace(/[\p{Cc}\s]+/gu, " ").trim().slice(0, 80) || undefined;
  };
  return { video, name: fact("name"), model: fact("hardware") };
}

/** A device can answer once for each question, and one answer may say more than the other. */
const combine = (a: OnvifDevice | undefined, b: OnvifDevice): OnvifDevice => ({ video: !!a?.video || b.video, name: a?.name ?? b.name, model: a?.model ?? b.model });

/** Asks the whole network which ONVIF devices are there. Gives none, rather than failing, if it can't ask. */
export function onvifDiscover(durationMs: number, to = { address: "239.255.255.250", port: PORT }): Promise<Map<string, OnvifDevice>> {
  return new Promise((resolve) => {
    const found = new Map<string, OnvifDevice>();
    const sock = dgram.createSocket("udp4");
    let again: NodeJS.Timeout | undefined;
    const finish = () => {
      clearTimeout(again);
      clearTimeout(end);
      sock.close();
      resolve(found);
    };
    const end = setTimeout(finish, durationMs);
    sock.on("message", (msg, from) => {
      const device = parseOnvif(msg.toString());
      if (device) found.set(from.address, combine(found.get(from.address), device));
    });
    sock.once("error", (e: NodeJS.ErrnoException) => {
      console.error("Camera search stopped early:", e.code ?? e.name);
      finish();
    });
    const noteProblem = noteProblems("Camera");
    const ask = () => {
      for (const type of ["video", "device"] as const) sock.send(question(type), to.port, to.address, noteProblem);
    };
    sock.bind(() => {
      ask();
      again = setTimeout(ask, Math.min(1000, durationMs / 2)); // UDP is lossy
    });
  });
}

/** Asks one device. */
export async function onvifUnicast(ip: string, port = PORT): Promise<OnvifDevice | null> {
  const replies = await Promise.all((["video", "device"] as const).map((type) => udpQuery(ip, port, question(type))));
  const devices = replies.flatMap((r) => (r && parseOnvif(r.toString())) ?? []);
  return devices.length ? devices.reduce<OnvifDevice | undefined>(combine, undefined)! : null;
}
