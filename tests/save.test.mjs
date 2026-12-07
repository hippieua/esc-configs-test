import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { accessEmail, appJwt, b64url, checkSaveRequest, fileNameOk, fromB64url, openPullRequest, pemToPkcs8 } from "../save.js";
import { configFileText } from "../logic.js";

const model = JSON.parse(readFileSync(new URL("../models/skywalker-120a-v2.json", import.meta.url), "utf8"));
const good = { format: 1, model: "skywalker-120a-v2", name: "Тест", values: [0, 0, 0, 4, 1, 0, 1, 0, 0, 3, 0, 0, 0, 0, 0] };
const repo = { owner: "o", name: "r", branch: "main" };
const NOW = 1796688000; // 2026-12-08T00:00:00Z
const enc = new TextEncoder();

test("file names", () => {
  assert.equal(fileNameOk("plane-6s.json"), true);
  for (const bad of ["Plane.json", "plane", "../x.json", "-x.json", "a b.json", ".json", "x.json.json", 5, "x".repeat(64) + ".json"]) {
    assert.equal(fileNameOk(bad), false, String(bad));
  }
});

test("save request check", () => {
  assert.deepEqual(checkSaveRequest({ file: "a.json", mode: "new", config: good }, model), { file: "a.json", mode: "new", config: good });
  assert.equal(checkSaveRequest({ file: "a.json", mode: "merge", config: good }, model).error, "syntax");
  assert.equal(checkSaveRequest({ file: "a.json", mode: "new", config: good, extra: 1 }, model).error, "syntax");
  assert.equal(checkSaveRequest({ file: "A.json", mode: "new", config: good }, model).error, "file");
  assert.equal(checkSaveRequest({ file: "a.json", mode: "new", config: { ...good, model: "other" } }, model).error, "config");
  assert.equal(checkSaveRequest({ file: "a.json", mode: "new", config: { ...good, values: good.values.map(() => 9) } }, model).error, "config");
  assert.equal(checkSaveRequest([], model).error, "syntax");
  assert.equal(checkSaveRequest(null, model).error, "syntax");
});

test("the App key is accepted in both PEM forms and the token verifies", async () => {
  for (const type of ["pkcs1", "pkcs8"]) {
    const { publicKey, privateKey } = generateKeyPairSync("rsa", {
      modulusLength: 2048, publicKeyEncoding: { type: "spki", format: "der" }, privateKeyEncoding: { type, format: "pem" },
    });
    assert.ok(pemToPkcs8(privateKey).length > 1000);
    const jwt = await appJwt("12345", privateKey, NOW);
    const [h, p, s] = jwt.split(".");
    const key = await crypto.subtle.importKey("spki", publicKey, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    assert.equal(await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, fromB64url(s), enc.encode(`${h}.${p}`)), true, type);
    assert.deepEqual(JSON.parse(new TextDecoder().decode(fromB64url(p))), { iat: NOW - 60, exp: NOW + 540, iss: "12345" });
  }
});

async function accessFixture() {
  const pair = await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
  const jwk = { ...(await crypto.subtle.exportKey("jwk", pair.publicKey)), kid: "k1" };
  const sign = async (payload, header = { alg: "RS256", kid: "k1" }) => {
    const h = b64url(enc.encode(JSON.stringify(header)));
    const p = b64url(enc.encode(JSON.stringify(payload)));
    const s = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", pair.privateKey, enc.encode(`${h}.${p}`));
    return `${h}.${p}.${b64url(new Uint8Array(s))}`;
  };
  const opts = { team: "team.example", aud: "AUD", now: NOW, fetchFn: async () => ({ json: async () => ({ keys: [jwk] }) }) };
  return { sign, opts };
}

test("access token: accepted only when signed, for this application, and not expired", async () => {
  const { sign, opts } = await accessFixture();
  const payload = { aud: ["AUD"], iss: "https://team.example", exp: NOW + 60, email: "a@example.org" };
  assert.equal(await accessEmail(await sign(payload), opts), "a@example.org");
  assert.equal(await accessEmail(await sign({ ...payload, aud: ["OTHER"] }), opts), null);
  assert.equal(await accessEmail(await sign({ ...payload, iss: "https://evil.example" }), opts), null);
  assert.equal(await accessEmail(await sign({ ...payload, exp: NOW }), opts), null);
  assert.equal(await accessEmail(await sign({ ...payload, email: "" }), opts), null);
  assert.equal(await accessEmail(await sign(payload, { alg: "RS256", kid: "unknown" }), opts), null);
  assert.equal(await accessEmail(await sign(payload, { alg: "none", kid: "k1" }), opts), null);
  const token = await sign(payload);
  const forged = token.split(".");
  forged[1] = b64url(enc.encode(JSON.stringify({ ...payload, email: "b@example.org" })));
  assert.equal(await accessEmail(forged.join("."), opts), null);
  assert.equal(await accessEmail("", opts), null);
  assert.equal(await accessEmail("a.b.c", opts), null);
});

/** A stand-in for GitHub that records what was asked of it. */
function fakeGitHub({ existing = null } = {}) {
  const calls = [];
  const fetchFn = async (url, init) => {
    const path = url.replace("https://api.github.com", "");
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ method: init.method, path, body });
    const answer = (status, data) => ({ status, json: async () => data });
    if (path === "/repos/o/r/installation") return answer(200, { id: 7 });
    if (path === "/app/installations/7/access_tokens") return answer(201, { token: "t" });
    if (path === "/repos/o/r/git/ref/heads/main") return answer(200, { object: { sha: "abc" } });
    if (init.method === "GET" && path.startsWith("/repos/o/r/contents/")) {
      return existing === null ? answer(404, {}) : answer(200, { sha: "old", content: Buffer.from(existing, "utf8").toString("base64") });
    }
    if (path === "/repos/o/r/git/refs") return answer(201, {});
    if (init.method === "PUT") return answer(existing === null ? 201 : 200, {});
    if (path === "/repos/o/r/pulls") return answer(201, { html_url: "https://github.com/o/r/pull/5" });
    return answer(500, {});
  };
  return { calls, fetchFn };
}

const { privateKey: APP_KEY } = generateKeyPairSync("rsa", {
  modulusLength: 2048, publicKeyEncoding: { type: "spki", format: "der" }, privateKeyEncoding: { type: "pkcs1", format: "pem" },
});
const env = (fetchFn) => ({ repo, appId: "1", appKey: APP_KEY, fetchFn, now: NOW });

test("a new configuration becomes one branch, one file and one pull request", async () => {
  const { calls, fetchFn } = fakeGitHub();
  const result = await openPullRequest({ file: "plane.json", mode: "new", config: good }, env(fetchFn));
  assert.deepEqual(result, { url: "https://github.com/o/r/pull/5" });
  const writes = calls.filter((c) => c.method !== "GET" && !c.path.includes("access_tokens"));
  assert.deepEqual(writes.map((c) => `${c.method} ${c.path}`),
    ["POST /repos/o/r/git/refs", "PUT /repos/o/r/contents/configs/plane.json", "POST /repos/o/r/pulls"]);
  assert.deepEqual(writes[0].body, { ref: "refs/heads/page/plane-20261208-000000", sha: "abc" });
  assert.equal(Buffer.from(writes[1].body.content, "base64").toString("utf8"), configFileText(good));
  assert.equal(writes[1].body.branch, "page/plane-20261208-000000");
  assert.equal("sha" in writes[1].body, false);
  assert.equal(writes[2].body.base, "main");
  assert.equal(writes[2].body.head, "page/plane-20261208-000000");
});

test("a change of an existing file carries its sha; nothing is written when the request does not fit the repository", async () => {
  const other = configFileText({ ...good, name: "Стара" });
  let gh = fakeGitHub({ existing: other });
  assert.deepEqual(await openPullRequest({ file: "plane.json", mode: "update", config: good }, env(gh.fetchFn)),
    { url: "https://github.com/o/r/pull/5" });
  assert.equal(gh.calls.find((c) => c.method === "PUT").body.sha, "old");

  const noWrites = (g) => assert.equal(g.calls.some((c) => c.method !== "GET" && !c.path.includes("access_tokens")), false);
  gh = fakeGitHub({ existing: other });
  assert.deepEqual(await openPullRequest({ file: "plane.json", mode: "new", config: good }, env(gh.fetchFn)), { error: "exists" });
  noWrites(gh);
  gh = fakeGitHub();
  assert.deepEqual(await openPullRequest({ file: "plane.json", mode: "update", config: good }, env(gh.fetchFn)), { error: "missing" });
  noWrites(gh);
  gh = fakeGitHub({ existing: configFileText(good).replace(/\n/g, "\r\n") });
  assert.deepEqual(await openPullRequest({ file: "plane.json", mode: "update", config: good }, env(gh.fetchFn)), { error: "same" });
  noWrites(gh);
});

test("a GitHub refusal or a bad key is reported, not thrown", async () => {
  const fetchFn = async () => ({ status: 401, json: async () => ({}) });
  assert.deepEqual(await openPullRequest({ file: "a.json", mode: "new", config: good }, env(fetchFn)), { error: "github" });
  assert.deepEqual(await openPullRequest({ file: "a.json", mode: "new", config: good }, { ...env(fetchFn), appKey: "not a key" }),
    { error: "github" });
});
