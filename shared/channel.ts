import type { NetworkInfo, WifiBand } from "./types.ts";

export interface Channel {
  number: number;
  band: WifiBand;
  /** Null if macOS didn't say */
  widthMhz: number | null;
}

const BANDS: Record<string, WifiBand> = { 2: "2.4 GHz", 5: "5 GHz", 6: "6 GHz" };

/** Reads macOS's description, such as "149 (5GHz, 80MHz)". Null without a band, because the bands reuse each other's numbers. */
export function parseChannel(text: string | null | undefined): Channel | null {
  const m = /^(\d+)\s*\(([256])(?:\.4)?\s*GHz(?:,\s*(\d+)\s*MHz)?/.exec(text ?? "");
  return m ? { number: Number(m[1]), band: BANDS[m[2]!]!, widthMhz: m[3] ? Number(m[3]) : null } : null;
}

/** The first and last 20 MHz channel in use. Above 2.4 GHz, wider channels are fixed groups of those. */
function span({ number, band, widthMhz }: Channel): [number, number] {
  const first = band === "6 GHz" ? 1 : number >= 149 ? 149 : 36;
  const size = 4 * Math.max(1, (widthMhz ?? 20) / 20);
  const start = first + Math.floor((number - first) / size) * size;
  return [start, start + size - 4];
}

/** Whether two networks would get in each other's way */
export function overlaps(a: Channel, b: Channel): boolean {
  if (a.band !== b.band) return false;
  // A 20 MHz channel here is about four numbers wide. A wider one reaches further, but macOS doesn't say which way
  if (a.band === "2.4 GHz") return Math.abs(a.number - b.number) < 5;
  const [[aFrom, aTo], [bFrom, bTo]] = [span(a), span(b)];
  return aFrom <= bTo && bFrom <= aTo;
}

export interface ChannelReport {
  channel: Channel;
  /** Other listings that overlap it, out of all those whose channel is known. Any could be the home's own access points */
  sharing: number;
  nearby: number;
  /** What to change, most useful first. Only things that are worth doing whatever the neighbors do */
  tips: { title: string; text: string }[];
}

/** Null when this Mac's channel isn't known, such as on a cable. */
export function channelReport(wifi: NetworkInfo["wifi"]): ChannelReport | null {
  const channel = parseChannel(wifi?.channel);
  if (!wifi || !channel) return null;
  const others = wifi.nearbyNetworks.map((n) => parseChannel(n.channel)).filter((c) => c !== null);
  const tips: ChannelReport["tips"] = [];
  if (channel.band === "2.4 GHz") {
    tips.push({
      title: "Use 5 GHz or 6 GHz where you can",
      text: "Your Mac was on 2.4 GHz, which is slower and shared with more devices. If your router has a faster band, join it when you’re close enough. 2.4 GHz reaches further, so it can still be the better choice far from the router.",
    });
    // 12 to 14 are only used in some countries, where other spacings can make sense
    if (channel.number < 11 && channel.number !== 1 && channel.number !== 6)
      tips.push({
        title: "Set the 2.4 GHz channel to 1, 6 or 11",
        text: `Your router is using channel ${channel.number}, which overlaps two of those three. Most networks use them because they don’t overlap each other. You can change it in your router’s Wi-Fi settings.`,
      });
    if ((channel.widthMhz ?? 0) > 20)
      tips.push({
        title: "Set the 2.4 GHz channel width to 20 MHz",
        text: `It’s ${channel.widthMhz} MHz now, which takes up most of the band, so it’s more likely to clash with other networks. You can change it in your router’s Wi-Fi settings.`,
      });
  }
  return { channel, sharing: others.filter((c) => overlaps(channel, c)).length, nearby: others.length, tips };
}
