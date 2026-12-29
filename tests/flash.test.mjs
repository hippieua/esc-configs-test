import assert from "node:assert/strict";
import { test } from "node:test";

import { UpdateError } from "../firmware.js";
import { flashFiles } from "../flash.js";

const files = ["app", "ota", "table", "boot"].map((name, i) => ({ name, address: i, data: new Uint8Array(100) }));

function fakeLoader({ chip = "ESP32-S3", size = "8MB", failAt = -1, stallAt = -1, enter } = {}) {
  const calls = [];
  return {
    calls,
    enter: enter ?? (async () => ({ chip, size })),
    write: async (file, onProgress) => {
      const i = files.indexOf(file);
      calls.push(file.name);
      onProgress(50);
      if (i === failAt) throw new Error("lost");
      if (i === stallAt) await new Promise(() => {});
      onProgress(100);
    },
    restart: async () => { calls.push("restart"); },
    close: async () => { calls.push("close"); },
  };
}
const fails = (promise, code, touched) =>
  assert.rejects(promise, (err) => err instanceof UpdateError && err.code === code && err.touched === touched);

test("all files in order, then restart; progress only grows to 100", async () => {
  const loader = fakeLoader();
  const seen = [];
  await flashFiles({ loader, files, onProgress: (p) => seen.push(p) });
  assert.deepEqual(loader.calls, ["app", "ota", "table", "boot", "restart", "close"]);
  assert.deepEqual(seen, [...seen].sort((a, b) => a - b));
  assert.equal(seen.at(-1), 100);
});

test("another chip or flash size: nothing is written", async () => {
  for (const found of [{ chip: "ESP32" }, { size: "4MB" }, { size: undefined }, { size: "16MB" }]) {
    const loader = fakeLoader(found.size === undefined && "size" in found ? { enter: async () => ({ chip: "ESP32-S3" }) } : found);
    await fails(flashFiles({ loader, files }), "chip", false);
    assert.deepEqual(loader.calls, ["restart", "close"]);
  }
});

test("the loader is not entered: nothing is written, and it ends in time", async () => {
  for (const enter of [async () => { throw new Error("no sync"); }, () => new Promise(() => {})]) {
    const loader = fakeLoader({ enter });
    await fails(flashFiles({ loader, files, loaderMs: 50 }), "loader", false);
    assert.deepEqual(loader.calls, ["restart", "close"]);
  }
});

test("an error or a stall at any file stops there and says that the device was changed", async () => {
  for (let i = 0; i < files.length; i++) {
    for (const how of [{ failAt: i }, { stallAt: i }]) {
      const loader = fakeLoader(how);
      await fails(flashFiles({ loader, files, stallMs: 50 }), "write", true);
      assert.deepEqual(loader.calls, [...files.slice(0, i + 1).map((f) => f.name), "restart", "close"]);
    }
  }
});

test("a restart or close that hangs or fails does not hide the result", async () => {
  const loader = fakeLoader();
  loader.restart = async () => { throw new Error("gone"); };
  loader.close = async () => { throw new Error("gone"); };
  await flashFiles({ loader, files });
});
