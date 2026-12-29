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

test("a short name inside another word doesn't decide what something is", () => {
  const vendors = {
    nas: ["Panasonic Corporation", "High-Gain Antennas LLC", "Micronas GmbH"],
    intel: ["Shenzhen Qihu Intelligent Technology Company Limited", "Intelbras"],
    dell: ["Modelleisenbahn GmbH", "DellKing Industrial Co., Ltd", "Italdata Ingegneria dell'Idea S.p.A.", "MAGO di Della Mora Walter"],
    imac: ["Simac Techniek NV"],
    echo: ["Techology, LLC", "EchoStar Mobile"],
    sonos: ["SonoSite, Inc.", "sonoscape", "SonoSound ApS", "Schunk Sonosystems GmbH"],
    bose: ["BOSER TECHNOLOGY CO., LTD."],
    mesh: ["Gremesh.com"],
    deco: ["VIDECOM LIMITED"],
    orbi: ["Orbit Irrigation", "ORBIS BV", "Orbic North America", "ORBISAT DA AMAZONIA IND E AEROL SA"],
    unifi: ["Unified Packet Systems Crop"],
    arris: ["Harris Corporation", "Garrison Technology"],
    pixel: ["Pixelworks, Inc.", "Megapixel VR"],
    iphone: ["Aiphone co.,Ltd"],
    tcl: ["NETCLEUS Systems Corporation"],
    vizio: ["Viziontech UK"],
    valve: ["SCANIVALVE CORP."],
    xbox: ["LexBox"],
    irobot: ["Unirobot Corporation"],
    ihome: ["ambiHome GmbH"],
    brother: ["McKay Brothers LLC"],
  };
  for (const [name, makers] of Object.entries(vendors)) for (const vendor of makers) assert.equal(kind({ vendor }), "unknown", `${name} in ${vendor}`);
  for (const hostname of ["jonas-pc", "harris-pc", "jepson-pc", "watchtower", "meshtastic", "canonical"]) assert.equal(kind({ hostname }), "unknown", hostname);
});

test("makers with short names are still recognized", () => {
  const vendors = {
    computer: ["Intel Corporate", "Dell Inc.", "LENOVO(BEIJING)CO., LTD.", "Apple, Inc."],
    router: ["eero inc.", "Arris", "Open Mesh, Inc.", "Ubiquiti Inc"],
    printer: ["Brother Industries, LTD.", "Seiko Epson Corporation", "CANON INC."],
    tv: ["TCL King Electrical Appliances(Huizhou)Co.,Ltd", "Vizio, Inc"],
    speaker: ["Bose Corporation", "Sonos, Inc."],
    console: ["Valve Corporation"],
    iot: ["iRobot Corporation"],
  };
  for (const [expected, makers] of Object.entries(vendors)) for (const vendor of makers) assert.equal(kind({ vendor }), expected, vendor);
});

test("short names are recognized next to numbers and underscores, and run into an owner, room or model", () => {
  const hostnames = {
    nas: ["mynas", "homenas", "alexsnas", "AlexNAS", "my_nas", "nas01", "NAS1A2B3C", "NASABCDEF", "TNAS-01", "truenas", "truenasscale", "ugreennas", "garagenas", "DiskStation"],
    speaker: ["echo_show", "EchoDot", "kitchenecho", "diningroomecho", "SonosZP", "SonosFive", "SonosRoamSL", "Bose-SoundTouch", "BoseSmartSpeaker"],
    router: ["deco_m5", "DecoX55", "Orbi-RBR50", "OrbiRBR750", "OrbiSatellite", "tplinkdeco", "UniFi-AP", "unificontroller", "wifimesh", "ARRIS-1234", "ArrisSBG6950"],
    computer: ["DELL-1234", "alexsdell", "dellxps13", "dellprecision5550", "DellAlienware", "intelnuc", "intel_nuc", "alexsimac", "iMacPro"],
    phone: ["Pixel-7", "Pixel7Pro", "pixel_8a", "alexspixel", "alexsapplewatch"],
    printer: ["EPSON1A2B3C", "EPSONABCDEF", "mycanon", "BrotherHL-L2350", "brotherhll2350dw"],
    tv: ["TCL-TV", "tcl_55"],
    console: ["XboxOne", "alexsxbox"],
    iot: ["irobot-123", "myirobot"],
  };
  for (const [expected, names] of Object.entries(hostnames)) for (const hostname of names) assert.equal(kind({ hostname }), expected, hostname);
  for (const service of ["_smb._tcp", "_ssh._tcp", "_sftp-ssh._tcp"]) assert.equal(kind({ mdnsServices: [service] }), "computer", service);
});

test("a camera that answers over ONVIF is recognized whatever its maker", () => {
  assert.equal(kind({ onvif: { video: true } }), "camera");
  assert.equal(kind({ onvif: { video: true }, vendor: "Espressif Inc.", openPorts: ports(22) }), "camera");
  assert.equal(kind({ onvif: { video: false, name: "Example Door Controller" } }), "unknown");
  assert.equal(kind({ onvif: { video: true }, isGateway: true }), "router");
});

test("a camera's web page gives it away", () => {
  const page = (banner: string, over: Parameters<typeof device>[0] = {}) => kind({ openPorts: [{ port: 80, service: "HTTP", banner }], ...over });
  for (const banner of ["IP Camera", "IPCamera Login", "Network Camera · Example", "NETSurveillance WEB", "index · DNVRS-Webs", "Hipcam", "NVR"]) {
    assert.equal(page(banner), "camera", banner);
    assert.equal(page(banner, { vendor: "Espressif Inc." }), "camera", banner);
  }
  assert.equal(page("Camera"), "camera");
});

test("a camera app on something else doesn't make it a camera", () => {
  const page = (banner: string, over: Parameters<typeof device>[0] = {}) => kind({ openPorts: [{ port: 80, service: "HTTP", banner }, ...ports(445)], ...over });
  assert.equal(page("Camera Station"), "computer");
  assert.equal(page("Network Camera", { vendor: "Synology Incorporated" }), "nas");
  assert.equal(page("NVR", { isGateway: true }), "router");
  assert.equal(page("Ring Manufacturing · nginx"), "computer");
  assert.equal(kind({ openPorts: [{ port: 80, service: "HTTP", banner: "Welcome to nginx!" }] }), "unknown");
});

test("the other camera ports count only when nothing else says what it is", () => {
  for (const port of [8554, 34567]) {
    assert.equal(kind({ openPorts: ports(port) }), "camera");
    assert.equal(kind({ openPorts: ports(22, port) }), "computer");
  }
  assert.equal(kind({ openPorts: ports(8000) }), "unknown"); // Plenty of other things use it
});
