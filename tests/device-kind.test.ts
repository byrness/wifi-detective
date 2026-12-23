import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyDevice } from "../server/scanner/analyze.ts";
import { device } from "./helpers.ts";

const kind = (over: Parameters<typeof device>[0]) => classifyDevice(device({ hostname: null, vendor: null, ...over }));

test("health and fitness equipment is recognized by its maker or name", () => {
  for (const vendor of ["Peloton Interactive, Inc", "Life Fitness / Div. of Brunswick", "Withings", "Concept2, Inc.", "Tonal", "OMRON HEALTHCARE Co., Ltd."]) assert.equal(kind({ vendor }), "fitness", vendor);
  for (const hostname of ["NordicTrack-Bike", "peloton-bike", "nordic track"]) assert.equal(kind({ hostname }), "fitness", hostname);
});

test("makers with similar names, or that make many things, aren't taken for it", () => {
  for (const vendor of ["Nordic Semiconductor ASA", "Tonalite Holding B.V.", "Wanlida Group Co., LTD"]) assert.equal(kind({ vendor }), "unknown", vendor);
  assert.equal(kind({ vendor: "Withings", isGateway: true }), "router");
});
