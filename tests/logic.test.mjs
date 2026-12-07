import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";

import {
  LineSplitter, buildPayload, buildPayload2, buildWifiPayload, checkConfig, configFileText, crc32, fromHex, modelMaxima,
  nameOk, parseGet2Reply, parseGetReply, parseInfo, parseNet, sameConfig,
} from "../logic.js";

const model = JSON.parse(readFileSync(new URL("../models/skywalker-120a-v2.json", import.meta.url), "utf8"));
const good = { format: 1, model: "skywalker-120a-v2", name: "Тест", values: [0, 0, 0, 4, 1, 0, 1, 0, 0, 3, 0, 0, 0, 0, 0] };

test("crc32 is the IEEE one", () => {
  assert.equal(crc32(new TextEncoder().encode("123456789")), 0xcbf43926);
});

test("payload equals the vector the firmware host tests accept", () => {
  // firmware/host_tests/test_esc_core.c: "@put 000000040100010000030000000000 476f6f64 6c910236" -> "@ok"
  assert.equal(buildPayload([0, 0, 0, 4, 1, 0, 1, 0, 0, 3, 0, 0, 0, 0, 0], "Good"),
    "000000040100010000030000000000 476f6f64 6c910236");
});

test("payload equals what a device returned for a Cyrillic name", () => {
  // read from board ...b6:a4 on 2026-12-07
  assert.equal(buildPayload([0, 0, 0, 0, 1, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0], "Тест заводські"),
    "000000000100010000000000000000 d0a2d0b5d181d18220d0b7d0b0d0b2d0bed0b4d181d18cd0bad196 b4e4836b");
});

test("get reply round trip and refusals", () => {
  const payload = buildPayload(good.values, good.name);
  assert.deepEqual(parseGetReply("@ok " + payload), { values: good.values, name: good.name });
  assert.equal(parseGetReply("@err none"), null);
  assert.equal(parseGetReply("@ok " + payload.slice(0, -1) + (payload.endsWith("0") ? "1" : "0")), null);
  assert.equal(parseGetReply("@ok " + payload.replace(/^00/, "01")), null);
  assert.equal(parseGetReply("@ok " + payload + " x"), null);
  assert.equal(parseGetReply("@ok zz " + payload.split(" ").slice(1).join(" ")), null);
  const noName = buildPayload(good.values, "").replace("  ", " - ");
  assert.deepEqual(parseGetReply("@ok " + noName), { values: good.values, name: "" });
});

test("info", () => {
  assert.deepEqual(parseInfo("@ok proto=1 fw=1.0.0 model=skywalker-120a-v2 busy=0 config=1"),
    { proto: "1", fw: "1.0.0", model: "skywalker-120a-v2", busy: "0", config: "1" });
  assert.equal(parseInfo("@err unknown"), null);
  assert.equal(parseInfo("@ok"), null);
});

test("model maxima", () => {
  assert.deepEqual(modelMaxima(model), [3, 2, 1, 6, 3, 2, 2, 1, 3, 3, 0, 0, 0, 0, 0]);
});

test("config check agrees with tools/check_configs.py on the same cases", () => {
  assert.deepEqual(checkConfig(good, model), []);
  const bad = [
    [], null, { format: 1 }, { ...good, extra: 1 }, { ...good, format: 2 }, { ...good, model: "other" },
    { ...good, name: "" }, { ...good, name: " a" }, { ...good, name: "a " }, { ...good, name: "x".repeat(25) },
    { ...good, name: "\u20ac" }, { ...good, name: "a\tb" }, { ...good, name: 5 },
    { ...good, values: Array(14).fill(0) }, { ...good, values: Array(16).fill(0) }, { ...good, values: "000" },
    { ...good, values: [0, 3, ...Array(13).fill(0)] }, { ...good, values: [...Array(12).fill(0), 1, 0, 0] },
    { ...good, values: [-1, ...Array(14).fill(0)] }, { ...good, values: [0.5, ...Array(14).fill(0)] },
    { ...good, values: [true, ...Array(14).fill(0)] },
  ];
  for (const config of bad) assert.notDeepEqual(checkConfig(config, model), [], JSON.stringify(config));
  assert.ok(nameOk("x".repeat(24)) && nameOk("Ґґ Літак 6S") && !nameOk("\u0460"));
});

test("repository configurations pass and keep their layout", () => {
  for (const file of readdirSync(new URL("../configs/", import.meta.url)).filter((f) => f.endsWith(".json"))) {
    const text = readFileSync(new URL("../configs/" + file, import.meta.url), "utf8").replace(/\r\n/g, "\n");
    const config = JSON.parse(text);
    assert.deepEqual(checkConfig(config, model), [], file);
    assert.equal(configFileText(config), text, file);
  }
});

test("hex", () => {
  assert.deepEqual(Array.from(fromHex("00ff10")), [0, 255, 16]);
  assert.equal(fromHex("0"), null);
  assert.equal(fromHex("0g"), null);
});

test("line splitter", () => {
  const s = new LineSplitter();
  assert.deepEqual(s.push("I (12) boot\r\n@ok pro"), ["I (12) boot"]);
  assert.deepEqual(s.push("to=1\n\n@err"), ["@ok proto=1"]);
  assert.deepEqual(s.push(" busy\r"), ["@err busy"]);
});

test("protocol 2 payloads equal the lines of the bench tool (tools/usb_config.py of the firmware repository)", () => {
  const values = [0, 0, 0, 4, 1, 0, 1, 0, 0, 3, 0, 0, 0, 0, 0];
  assert.equal(buildPayload2(values, "Good", "good.json"),
    "000000040100010000030000000000 476f6f64 676f6f642e6a736f6e 246e5c24");
  // without a file the checksum is that of the protocol 1 line: the same bytes
  assert.equal(buildPayload2(values, "Good", ""), "000000040100010000030000000000 476f6f64 - 6c910236");
  assert.equal(buildPayload2(values, "Good", null), buildPayload2(values, "Good", ""));
});

test("get2 reply round trip and refusals", () => {
  const payload = buildPayload2(good.values, good.name, "test.json");
  assert.deepEqual(parseGet2Reply("@ok " + payload), { values: good.values, name: good.name, file: "test.json" });
  assert.deepEqual(parseGet2Reply("@ok " + buildPayload2(good.values, good.name, "")),
    { values: good.values, name: good.name, file: "" });
  assert.equal(parseGet2Reply("@err none"), null);
  assert.equal(parseGet2Reply("@ok " + buildPayload(good.values, good.name)), null); // a protocol 1 reply
  assert.equal(parseGet2Reply("@ok " + payload.slice(0, -1) + (payload.endsWith("0") ? "1" : "0")), null);
  assert.equal(parseGet2Reply("@ok " + payload.replace("00", "01")), null);
});

test("wifi payload", () => {
  assert.equal(buildWifiPayload("Workshop 2.4", "password1"), "576f726b73686f7020322e34 70617373776f726431 3e7948f6");
  assert.equal(buildWifiPayload("Open", ""), "4f70656e - 04422c9a");
  assert.equal(buildWifiPayload("", "password1"), null);
  assert.equal(buildWifiPayload("x".repeat(33), "password1"), null);
  assert.equal(buildWifiPayload("Net", "short"), null);
  assert.equal(buildWifiPayload("Net", "x".repeat(64)), null);
  assert.notEqual(buildWifiPayload("Мережа", "x".repeat(63)), null);
});

test("net reply", () => {
  assert.deepEqual(parseNet("@ok state=off ssid=-"), { state: "off", ssid: "" });
  assert.deepEqual(parseNet("@ok state=joining ssid=576f726b73686f7020322e34"), { state: "joining", ssid: "Workshop 2.4" });
  assert.equal(parseNet("@ok state=off"), null);
  assert.equal(parseNet("@err unknown"), null);
  assert.equal(parseNet("@ok state=off ssid=ff"), null); // not UTF-8
});

test("the file is followed only for an unchanged repository configuration", () => {
  assert.equal(sameConfig(good, { ...good }), true);
  assert.equal(sameConfig(good, { ...good, name: "Інша" }), false);
  assert.equal(sameConfig(good, { ...good, values: good.values.map((v, i) => (i === 3 ? 0 : v)) }), false);
  assert.equal(sameConfig(good, null), false);
});
