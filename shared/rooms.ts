import { signalQuality } from "./signal.ts";
import { quietProblem, type Answer } from "./slowdown.ts";
import type { RoomCheck } from "./types.ts";

export const ROOM_NAME_MAX = 40;

/** "office" and "Office" are the same room. The database compares them the same way, which is only for A to Z */
export const sameRoom = (a: string, b: string) => fold(a) === fold(b);
const fold = (s: string) => s.replace(/[A-Z]/g, (c) => c.toLowerCase());

/** What one room's check says about the Wi-Fi there. A problem past the router isn't the room's fault, so it's never blamed on it. */
export function roomAnswer({ signalDbm, band, quiet }: Pick<RoomCheck, "signalDbm" | "band" | "quiet">): Answer {
  const level = signalQuality(signalDbm);
  const problem = quietProblem(quiet);

  if (level === "Weak")
    return {
      tone: "bad",
      title: "Weak signal",
      text: `${problem === "link" ? "Replies were slow or got lost here too." : "It may still work, but expect slow speeds and dropouts."} The router is too far away, or walls are in the way. Moving the router closer or adding an access point near here would help. If you already have more than one, turn Wi-Fi off and on here and measure again, in case your Mac was holding on to a farther one.`,
    };
  if (problem === "link")
    return {
      tone: "bad",
      title: "Enough signal, but unreliable",
      text: `Replies from your router were slow or got lost, although the signal is ${level.toLowerCase()}. That’s often interference or a busy network. ${band === "2.4 GHz" ? "Your Mac was on the 2.4 GHz band, which is the most crowded, so try 5 GHz or 6 GHz if your router has it." : "Measure again in a few minutes to see whether it lasts."}`,
    };
  if (problem === "unknown")
    return { tone: "unknown", title: `${level} signal, but couldn’t tell how well it works`, text: "There weren’t enough replies to tell a problem in this room from one past your router. Some networks block the messages this check times." };
  if (problem === "beyond")
    return {
      tone: "unknown",
      title: `${level} signal, but the internet was slow`,
      text: "Your router replied well, so the Wi-Fi works here. Replies from the internet were slow or didn’t arrive, which isn’t about this room. “Where’s the slowdown?” below can help.",
    };
  if (level === "Fair")
    return { tone: "unknown", title: "Usable, but not strong", text: "Replies were quick. Large downloads may be slower here, and a closed door or a device with a smaller antenna, such as a phone, could make it worse." };
  return { tone: "good", title: "Works well here", text: "The signal is strong enough and replies were quick." };
}

/** Each room's latest check, weakest signal first, with the one before it. Takes checks latest first. */
export function compareRooms(checks: RoomCheck[]): { latest: RoomCheck; before: RoomCheck | null }[] {
  const rooms: { latest: RoomCheck; before: RoomCheck | null }[] = [];
  for (const c of checks) {
    const seen = rooms.find((r) => sameRoom(r.latest.room, c.room));
    if (!seen) rooms.push({ latest: c, before: null });
    else seen.before ??= c;
  }
  return rooms.sort((a, b) => a.latest.signalDbm - b.latest.signalDbm);
}
