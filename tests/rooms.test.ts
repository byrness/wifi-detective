import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { parseRadio, summarizeRadio, watchRadio } from "../server/scanner/health.ts";
import { compareRooms, roomAnswer } from "../shared/rooms.ts";
import type { Delay, RoomCheck } from "../shared/types.ts";

const d = (ms: number | null, lostPct = 0): Delay => ({ ms, lostPct });
const check = (over: Partial<RoomCheck> = {}): RoomCheck => ({
  at: "2026-01-02T12:00:00.000Z",
  room: "Office",
  signalDbm: -50,
  lowestDbm: -52,
  noiseDbm: -92,
  band: "5 GHz",
  quiet: { router: d(5), internet: d(18) },
  speed: null,
  ...over,
});
const title = (over: Partial<RoomCheck>) => roomAnswer(check(over)).title;

describe("what a room's check says", () => {
  test("blames the room only for the part up to the router", () => {
    assert.equal(title({}), "Works well here");
    assert.equal(title({ signalDbm: -76 }), "Weak signal");
    assert.equal(title({ signalDbm: -75 }), "Usable, but not strong");
    assert.equal(title({ quiet: { router: d(60), internet: d(80) } }), "Enough signal, but unreliable");
    assert.equal(title({ quiet: { router: d(5), internet: d(300) } }), "Excellent signal, but the internet was slow");
    assert.equal(title({ quiet: { router: d(5), internet: d(null, 100) } }), "Excellent signal, but the internet was slow");
    assert.equal(title({ quiet: { router: d(null, 100), internet: d(null, 100) } }), "Excellent signal, but couldn’t tell how well it works");
  });

  test("a router that puts its own replies last isn't a problem", () => {
    assert.equal(title({ quiet: { router: d(60, 20), internet: d(18) } }), "Works well here");
    assert.equal(title({ quiet: { router: null, internet: d(18) } }), "Works well here");
  });

  test("suggests another band only on the crowded one", () => {
    const text = (band: RoomCheck["band"]) => roomAnswer(check({ band, quiet: { router: d(60), internet: d(80) } })).text;
    assert.match(text("2.4 GHz"), /try 5 GHz/);
    assert.doesNotMatch(text("5 GHz"), /try 5 GHz/);
    assert.doesNotMatch(text(null), /GHz/);
  });
});

test("rooms are compared by their latest check, weakest first", () => {
  const checks = [check({ room: "office", signalDbm: -60 }), check({ room: "Garage", signalDbm: -80 }), check({ signalDbm: -70 }), check({ signalDbm: -90 })];
  assert.deepEqual(
    compareRooms(checks).map((r) => [r.latest.room, r.latest.signalDbm, r.before?.signalDbm]),
    [["Garage", -80, undefined], ["office", -60, -70]],
  );
  assert.deepEqual(compareRooms([]), []);
});

describe("reading the signal", () => {
  test("takes macOS's 0 to mean it doesn't know", () => {
    assert.deepEqual(parseRadio("-61 -93 1\n"), { dbm: -61, noiseDbm: -93, band: "2.4 GHz" });
    assert.deepEqual(parseRadio("-61 0 0"), { dbm: -61, noiseDbm: null, band: null });
    assert.equal(parseRadio("0 0 0"), null);
  });

  test("averages the readings and keeps the lowest", () => {
    const at = (dbm: number, noiseDbm: number | null = null) => ({ dbm, noiseDbm, band: null });
    assert.deepEqual(summarizeRadio([at(-60, -90), at(-70), at(-61)]), { signalDbm: -64, lowestDbm: -70, noiseDbm: -90, band: null });
    assert.equal(summarizeRadio([]), null);
  });

  test("stops when what it's watching fails", async () => {
    const { PATH } = process.env;
    process.env.PATH = "/none";
    try {
      await assert.rejects(watchRadio("en0", Promise.reject(new Error("failed"))), /failed/);
    } finally {
      process.env.PATH = PATH;
    }
  });
});
