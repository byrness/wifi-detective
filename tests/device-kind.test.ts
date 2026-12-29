import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyDevice } from "../server/scanner/analyze.ts";
import { device, ports } from "./helpers.ts";

const kind = (over: Parameters<typeof device>[0]) => classifyDevice(device({ hostname: null, vendor: null, ...over }));

test("health and fitness equipment is recognized by its maker or name", () => {
  for (const vendor of ["Peloton Interactive, Inc", "Life Fitness / Div. of Brunswick", "Withings", "Concept2, Inc.", "Tonal", "OMRON HEALTHCARE Co., Ltd."]) assert.equal(kind({ vendor }), "fitness", vendor);
  for (const hostname of ["NordicTrack-Bike", "peloton-bike", "nordic track"]) assert.equal(kind({ hostname }), "fitness", hostname);
});

test("makers with similar names, or that make many things, aren't taken for it", () => {
  for (const vendor of ["Nordic Semiconductor ASA", "Tonalite Holding B.V.", "Wanlida Group Co., LTD"]) assert.equal(kind({ vendor }), "unknown", vendor);
  assert.equal(kind({ vendor: "Withings", isGateway: true }), "router");
});

test("cameras are recognized by their maker or name", () => {
  for (const vendor of ["Ring LLC", "Blink by Amazon", "Arlo Technology", "Hangzhou Hikvision Digital Technology Co.,Ltd.", "Axis Communications AB", "Lorex Technology Inc.", "SWANN COMMUNICATIONS PTY LTD", "Hangzhou Ezviz Software Co.,Ltd.", "Zhejiang Uniview Technologies Co.,Ltd.", "Verkada Inc"])
    assert.equal(kind({ vendor }), "camera", vendor);
  for (const hostname of ["Ring-Doorbell", "ring_front", "front_arlo_2", "Tapo_C200", "tapo-D230", "Tapo TC70", "garage-camera", "video-doorbell"]) assert.equal(kind({ hostname }), "camera", hostname);
  assert.equal(kind({ mdnsServices: ["_axis-video._tcp"] }), "camera");
});

test("a camera's name inside another word doesn't make something a camera", () => {
  for (const vendor of ["Murata Manufacturing Co., Ltd.", "Globalcom Engineering SPA", "GN Hearing A/S", "RING ACCESS, INC.", "Blink Services AB", "AXIS CORPORATION", "DATAPOINT CORPORATION"]) assert.equal(kind({ vendor }), "unknown", vendor);
  assert.equal(kind({ vendor: "Murata Manufacturing Co., Ltd.", hostname: "Carlos-iPhone" }), "phone");
  for (const hostname of ["Tapo_P100", "Tapo_L530"]) assert.equal(kind({ hostname }), "iot", hostname);
});

test("a video stream means a camera only when nothing else says what it is", () => {
  const openPorts = ports(554);
  assert.equal(kind({ openPorts }), "camera");
  assert.equal(kind({ openPorts, randomizedMac: true }), "camera");
  assert.equal(kind({ openPorts, vendor: "Roku, Inc." }), "tv");
  assert.equal(kind({ openPorts, vendor: "Synology Incorporated" }), "nas");
  assert.equal(kind({ openPorts, isGateway: true }), "router");
  assert.equal(kind({ openPorts: ports(80) }), "unknown");
});
