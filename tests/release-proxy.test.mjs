import assert from "node:assert/strict";
import { test } from "node:test";

import { releaseFile, releaseFileUrl } from "../release-proxy.js";
import { b64url } from "../save.js";

const repo = { owner: "o", name: "r", branch: "main" };
const NOW = 1798500000;
const enc = new TextEncoder();
const base = "https://github.com/o/r/releases/download";

test("only our release files have an address", () => {
  assert.equal(releaseFileUrl("/api/firmware/v1.1.4/bootloader.bin", repo), `${base}/v1.1.4/bootloader.bin`);
  for (const bad of ["/api/firmware/v1.1.4/other.bin", "/api/firmware/v1.1.4/", "/api/firmware/latest/bootloader.bin", "/api/firmware/1.1.4/bootloader.bin",
    "/api/firmware/v1.1.4-rc1/bootloader.bin", "/api/firmware/v1.1.4/x/bootloader.bin", "/api/firmware/../v1.1.4/bootloader.bin",
    "/api/firmware/v1.1.4%2f..%2fx/bootloader.bin", "/api/firmware/v1.1.4/__proto__", "/api/save"]) {
    assert.equal(releaseFileUrl(bad, repo), null, bad);
  }
});

test("the route: sign-in, method, address, GitHub's failures", async () => {
  const alg = { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" };
  const pair = await crypto.subtle.generateKey(alg, true, ["sign", "verify"]);
  const jwk = { ...(await crypto.subtle.exportKey("jwk", pair.publicKey)), kid: "k1" };
  const part = (v) => b64url(enc.encode(JSON.stringify(v)));
  const body = `${part({ alg: "RS256", kid: "k1" })}.${part({ aud: ["AUD"], iss: "https://team.example", exp: NOW + 60, email: "a@b.c" })}`;
  const token = `${body}.${b64url(new Uint8Array(await crypto.subtle.sign(alg.name, pair.privateKey, enc.encode(body))))}`;

  const asked = [];
  let github = async () => new Response(new Uint8Array([1, 2, 3]));
  const fetchFn = async (url) => {
    if (url.endsWith("/cdn-cgi/access/certs")) return Response.json({ keys: [jwk] });
    asked.push(url);
    return github();
  };
  const call = (path, { method = "GET", jwt = token } = {}) => releaseFile(
    new Request(`https://page.example${path}`, { method, headers: jwt ? { "Cf-Access-Jwt-Assertion": jwt } : {} }),
    { repo, team: "team.example", aud: "AUD", fetchFn, now: NOW });
  const path = "/api/firmware/v1.1.4/esc_programmer.bin";

  assert.equal((await call(path, { jwt: "" })).status, 403);
  assert.equal((await call(path, { jwt: token.slice(0, -4) + "AAAA" })).status, 403);
  assert.equal((await call(path, { method: "POST" })).status, 405);
  assert.equal((await call("/api/firmware/v1.1.4/save.js")).status, 404);
  assert.deepEqual(asked, []); // nothing of the above reached GitHub

  const good = await call(path);
  assert.equal(good.status, 200);
  assert.deepEqual([...new Uint8Array(await good.arrayBuffer())], [1, 2, 3]);
  assert.deepEqual(asked, [`${base}/v1.1.4/esc_programmer.bin`]);

  github = async () => new Response("", { status: 404 });
  assert.equal((await call(path)).status, 404);
  github = async () => new Response("", { status: 500 });
  assert.equal((await call(path)).status, 502);
  github = async () => { throw new Error("down"); };
  assert.equal((await call(path)).status, 502);
});
