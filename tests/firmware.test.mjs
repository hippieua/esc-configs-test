import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";

import { FILES, UpdateError, compareVersions, decide, downloadRelease, readAppImage, readRelease } from "../firmware.js";

const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");

export function appImage(version, project = "esc_programmer", chip = 9) {
  const bytes = new Uint8Array(400);
  const view = new DataView(bytes.buffer);
  bytes[0] = 0xe9;
  view.setUint16(12, chip, true);
  view.setUint32(32, 0xabcd5432, true);
  bytes.set(new TextEncoder().encode(version), 48);
  bytes.set(new TextEncoder().encode(project), 80);
  return bytes;
}

function fixture(version = "1.1.5", app = appImage(version)) {
  const content = new Map(FILES.map((f, i) => [f.name, i === 0 ? app : new Uint8Array(100 + i).fill(i)]));
  const data = {
    tag_name: `v${version}`,
    assets: [...content].map(([name, bytes]) => ({ name, size: bytes.length, digest: `sha256:${hash(bytes)}` })),
  };
  const fetchFn = async (url) => {
    const bytes = content.get(url.split("/").pop());
    return url.startsWith(`/api/firmware/v${version}/`) && bytes ? new Response(bytes) : new Response("", { status: 404 });
  };
  return { content, data, fetchFn };
}

const rejects = (promise, code) => assert.rejects(promise, (err) => err instanceof UpdateError && err.code === code && !err.touched);

test("no file reaches the stored configuration or another file", () => {
  const ranges = [...FILES.map((f) => [f.address, f.address + f.room]), [0x9000, 0xf000]].sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < ranges.length; i++) assert.ok(ranges[i][0] >= ranges[i - 1][1], ranges[i][0].toString(16));
  assert.equal(FILES[0].name, "esc_programmer.bin"); // the application is written first
});

test("versions compare as numbers", () => {
  assert.ok(compareVersions("1.1.9", "1.1.10") < 0);
  assert.ok(compareVersions("2.0.0", "1.9.9") > 0);
  assert.equal(compareVersions("1.1.4", "1.1.4"), 0);
  for (const bad of ["1.1", "v1.1.4", "1.1.4-dirty", "", undefined]) assert.equal(compareVersions(bad, "1.1.4"), null);
});

test("the release published as 1.1.4 is read", () => {
  const sums = {
    "bootloader.bin": [20576, "18800e3955e05e99427362be1254ee82a95285f9ea4239734ec28a8010c6e249"],
    "esc_programmer.bin": [1390032, "a1315f258b4f5baac12c19c9bfe0d20c3c87da8307eaba209002f9ffbeaf47ec"],
    "ota_data_initial.bin": [8192, "7d2c7ac4888bfd75cd5f56e8d61f69595121183afc81556c876732fd3782c62f"],
    "partition-table.bin": [3072, "19be4388cd8b5f37890c91419f9a5ef182ba88efd24dbc5bdf1cd2f13c12f04d"],
  };
  const assets = Object.entries(sums).map(([name, [size, sum]]) => ({ name, size, digest: `sha256:${sum}` }));
  const release = readRelease({ tag_name: "v1.1.4", assets });
  assert.equal(release.version, "1.1.4");
  assert.deepEqual(release.files.map((f) => f.address), [0x20000, 0xf000, 0x8000, 0]);
});

test("a release that cannot be used over USB", () => {
  const { data } = fixture();
  assert.deepEqual(readRelease({ ...data, assets: data.assets.slice(0, 1) }), { version: "1.1.5", error: "files" }); // as 1.1.3 was
  const change = (i, patch) => ({ ...data, assets: data.assets.map((a, k) => (k === i ? { ...a, ...patch } : a)) });
  for (const patch of [{ digest: null }, { digest: "sha256:12" }, { size: 0 }, { size: 0x300001 }, { name: "Esc_programmer.bin" }]) {
    assert.equal(readRelease(change(0, patch)).error, "files", JSON.stringify(patch));
  }
  for (const bad of [null, {}, { ...data, tag_name: "latest" }, { ...data, tag_name: "v1.1" }, { tag_name: "v1.1.5" }]) {
    assert.equal(readRelease(bad).error, "release");
  }
});

test("what is offered", () => {
  const release = readRelease(fixture().data);
  const info = (fw, busy = "0") => ({ proto: "2", fw, model: "m", busy });
  assert.deepEqual(decide(info("1.1.4"), release), { action: "update", reason: "older" });
  assert.deepEqual(decide(info("1.0.0"), release), { action: "update", reason: "older" });
  assert.deepEqual(decide(info("1.1.5"), release), { action: "none", reason: "current" });
  assert.deepEqual(decide(info("1.2.0"), release), { action: "none", reason: "newer" });
  assert.deepEqual(decide(info("1.1.4", "1"), release), { action: "none", reason: "busy" });
  assert.deepEqual(decide({ proto: "2", fw: "1.1.4", model: "m" }, release), { action: "none", reason: "busy" }); // state unknown
  assert.deepEqual(decide(info("custom"), release), { action: "none", reason: "version" });
  assert.deepEqual(decide(null, release), { action: "install", reason: "silent" });
  assert.deepEqual(decide(null, null), { action: "none", reason: "release" });
  assert.deepEqual(decide(null, { version: "1.1.3", error: "files" }), { action: "none", reason: "files" });
});

test("application image", () => {
  assert.deepEqual(readAppImage(appImage("1.1.5")), { version: "1.1.5", project: "esc_programmer" });
  assert.equal(readAppImage(appImage("1.1.5", "esc_programmer", 0)), null); // another chip
  assert.equal(readAppImage(new Uint8Array(400)), null);
  assert.equal(readAppImage(appImage("1.1.5").subarray(0, 200)), null);
});

test("download: everything is checked before the device", async () => {
  const good = fixture();
  const release = readRelease(good.data);
  const files = await downloadRelease(release, good.fetchFn);
  assert.deepEqual(files.map((f) => [f.name, f.address, f.data.length]), release.files.map((f) => [f.name, f.address, f.size]));

  await rejects(downloadRelease(release, async () => new Response("", { status: 403 })), "download");
  await rejects(downloadRelease(release, async () => { throw new TypeError("offline"); }), "download");
  for (const { name } of FILES) {
    const damaged = async (url) => {
      const bytes = new Uint8Array(await (await good.fetchFn(url)).arrayBuffer());
      if (url.endsWith(name)) bytes[bytes.length - 1] ^= 1;
      return new Response(bytes);
    };
    await rejects(downloadRelease(release, damaged), "checksum");
    const cut = async (url) => (url.endsWith(name) ? new Response(new Uint8Array(3)) : good.fetchFn(url));
    await rejects(downloadRelease(release, cut), "checksum");
  }
  for (const app of [appImage("1.1.4"), appImage("1.1.5", "other")]) { // intact, but not what the tag says
    const wrong = fixture("1.1.5", app);
    await rejects(downloadRelease(readRelease(wrong.data), wrong.fetchFn), "image");
  }
});
