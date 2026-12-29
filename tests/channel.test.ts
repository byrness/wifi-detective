import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { channelReport, overlaps, parseChannel } from "../shared/channel.ts";
import { wifi } from "./helpers.ts";

const report = (channel: string | null, ...nearby: (string | null)[]) =>
  channelReport(wifi("WPA3 Personal", { channel, nearbyNetworks: nearby.map((c) => ({ security: null, channel: c, signalDbm: null })) }));
const tips = (channel: string) => report(channel)!.tips.map((t) => t.title);
const overlap = (a: string, b: string) => {
  const [x, y] = [parseChannel(a)!, parseChannel(b)!];
  assert.equal(overlaps(x, y), overlaps(y, x), "the same both ways");
  return overlaps(x, y);
};

test("reads macOS's description of a channel", () => {
  assert.deepEqual(parseChannel("149 (5GHz, 80MHz)"), { number: 149, band: "5 GHz", widthMhz: 80 });
  assert.deepEqual(parseChannel("8 (2GHz, 20MHz)"), { number: 8, band: "2.4 GHz", widthMhz: 20 });
  assert.deepEqual(parseChannel("37 (6GHz, 160MHz)"), { number: 37, band: "6 GHz", widthMhz: 160 });
  assert.deepEqual(parseChannel("6 (2GHz)"), { number: 6, band: "2.4 GHz", widthMhz: null });
  for (const unknown of [null, undefined, "", "36", "Unknown", "(5GHz, 80MHz)"]) assert.equal(parseChannel(unknown), null, String(unknown));
});

describe("overlapping channels", () => {
  test("on 2.4 GHz, only 1, 6 and 11 keep clear of each other", () => {
    assert.equal(overlap("1 (2GHz, 20MHz)", "6 (2GHz, 20MHz)"), false);
    assert.equal(overlap("6 (2GHz, 20MHz)", "11 (2GHz, 20MHz)"), false);
    assert.equal(overlap("6 (2GHz, 20MHz)", "8 (2GHz, 20MHz)"), true);
  });

  test("above it, a wide channel covers its whole group", () => {
    assert.equal(overlap("36 (5GHz, 80MHz)", "48 (5GHz, 20MHz)"), true);
    assert.equal(overlap("48 (5GHz, 80MHz)", "52 (5GHz, 80MHz)"), false);
    assert.equal(overlap("48 (5GHz, 160MHz)", "52 (5GHz, 20MHz)"), true);
    assert.equal(overlap("36 (5GHz, 20MHz)", "40 (5GHz, 20MHz)"), false);
    assert.equal(overlap("144 (5GHz, 80MHz)", "149 (5GHz, 80MHz)"), false);
    assert.equal(overlap("161 (5GHz, 80MHz)", "149 (5GHz, 20MHz)"), true);
  });

  test("different bands never do", () => assert.equal(overlap("37 (6GHz, 20MHz)", "37 (5GHz, 20MHz)"), false));
});

describe("tips", () => {
  const [BAND, CHANNEL, WIDTH] = ["Use 5 GHz or 6 GHz where you can", "Set the 2.4 GHz channel to 1, 6 or 11", "Set the 2.4 GHz channel width to 20 MHz"];
  test("are only about 2.4 GHz", () => {
    assert.deepEqual(tips("149 (5GHz, 80MHz)"), []);
    assert.deepEqual(tips("5 (6GHz, 160MHz)"), []);
    for (const n of [1, 6, 11, 13]) assert.deepEqual(tips(`${n} (2GHz, 20MHz)`), [BAND], String(n));
    assert.deepEqual(tips("8 (2GHz, 20MHz)"), [BAND, CHANNEL]);
    assert.deepEqual(tips("4 (2GHz, 40MHz)"), [BAND, CHANNEL, WIDTH]);
    assert.deepEqual(tips("6 (2GHz)"), [BAND], "an unknown width isn't a wide one");
  });

  test("don't depend on how busy the channel is, which macOS can't really say", () => {
    const busy = report("149 (5GHz, 80MHz)", ...Array<string>(20).fill("149 (5GHz, 80MHz)"))!;
    assert.deepEqual([busy.sharing, busy.tips], [20, []]);
  });
});

test("only counts networks whose channel is known, and says nothing without its own", () => {
  const { sharing, nearby } = report("6 (2GHz, 20MHz)", "6 (2GHz, 20MHz)", "11 (2GHz, 20MHz)", "149 (5GHz, 80MHz)", null, "6")!;
  assert.deepEqual([sharing, nearby], [1, 3]);
  assert.equal(report(null, "6 (2GHz, 20MHz)"), null);
  assert.equal(channelReport(null), null);
});
