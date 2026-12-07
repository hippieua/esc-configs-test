// The save function's logic: checks a submitted configuration and opens a pull request with one file under configs/.
// No Cloudflare API here: `fetchFn`, the clock and the keys come from the caller, so it runs under `node --test` too.
import { checkConfig, configFileText } from "./logic.js";

const enc = new TextEncoder();

export function b64url(bytes) {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function fromB64url(text) {
  const bin = atob(text.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(bin, (ch) => ch.charCodeAt(0));
}

/** File names of the repository: lower-case letters, digits and "-", ending in ".json". The rule of the firmware (profile.c). */
export function fileNameOk(file) {
  return typeof file === "string" && file.length <= 68 && /^[a-z0-9][a-z0-9-]*\.json$/.test(file);
}

/**
 * Checks the body of a save request. Returns {file, mode, config} or {error}.
 * mode "new": the file must not exist yet; "update": it must exist and differ.
 */
export function checkSaveRequest(body, model) {
  if (body === null || typeof body !== "object" || Array.isArray(body)) return { error: "syntax" };
  if (Object.keys(body).sort().join(",") !== "config,file,mode") return { error: "syntax" };
  if (body.mode !== "new" && body.mode !== "update") return { error: "syntax" };
  if (!fileNameOk(body.file)) return { error: "file" };
  if (checkConfig(body.config, model).length > 0) return { error: "config" };
  return { file: body.file, mode: body.mode, config: body.config };
}

// ---- Cloudflare Access: who is asking ----

/**
 * Verifies the Access token of a request. Returns the signed-in address, or null.
 * The host is behind Access already; this check makes the function refuse anything that reached it another way.
 */
export async function accessEmail(token, { team, aud, fetchFn, now }) {
  try {
    const [h, p, s] = token.split(".");
    const header = JSON.parse(new TextDecoder().decode(fromB64url(h)));
    const payload = JSON.parse(new TextDecoder().decode(fromB64url(p)));
    if (header.alg !== "RS256") return null;
    const certs = await (await fetchFn(`https://${team}/cdn-cgi/access/certs`)).json();
    const jwk = certs.keys.find((k) => k.kid === header.kid);
    if (!jwk) return null;
    const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    if (!(await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, fromB64url(s), enc.encode(`${h}.${p}`)))) return null;
    const auds = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
    if (!auds.includes(aud) || payload.iss !== `https://${team}`) return null;
    if (typeof payload.exp !== "number" || payload.exp <= now) return null;
    return typeof payload.email === "string" && payload.email ? payload.email : null;
  } catch {
    return null;
  }
}

// ---- GitHub App: the token ----

function derLength(n) {
  if (n < 0x80) return [n];
  const out = [];
  for (let v = n; v > 0; v >>>= 8) out.unshift(v & 0xff);
  return [0x80 | out.length, ...out];
}

/** GitHub hands out the App key as PKCS#1 ("BEGIN RSA PRIVATE KEY"); WebCrypto takes PKCS#8 only. Both are accepted. */
export function pemToPkcs8(pem) {
  const body = Uint8Array.from(atob(pem.replace(/-----[A-Z ]+-----/g, "").replace(/\s+/g, "")), (ch) => ch.charCodeAt(0));
  if (!pem.includes("BEGIN RSA PRIVATE KEY")) return body;
  const algorithm = [0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00]; // rsaEncryption
  const inner = [0x02, 0x01, 0x00, ...algorithm, 0x04, ...derLength(body.length), ...body];
  return Uint8Array.from([0x30, ...derLength(inner.length), ...inner]);
}

export async function appJwt(appId, pem, now) {
  const key = await crypto.subtle.importKey("pkcs8", pemToPkcs8(pem), { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const head = b64url(enc.encode(JSON.stringify({ alg: "RS256", typ: "JWT" })));
  const body = b64url(enc.encode(JSON.stringify({ iat: now - 60, exp: now + 540, iss: String(appId) })));
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, enc.encode(`${head}.${body}`));
  return `${head}.${body}.${b64url(new Uint8Array(sig))}`;
}

// ---- GitHub: one branch, one file, one pull request ----

class Refusal extends Error {}

async function gh(fetchFn, token, method, path, body) {
  const response = await fetchFn(`https://api.github.com${path}`, {
    method,
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "User-Agent": "esc-configs-save",
      "X-GitHub-Api-Version": "2022-11-28",
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: response.status, data: response.status === 204 ? null : await response.json().catch(() => null) };
}

function utf8FromB64(text) {
  return new TextDecoder().decode(Uint8Array.from(atob(text.replace(/\s+/g, "")), (ch) => ch.charCodeAt(0)));
}

/**
 * Opens the pull request. Returns {url} or {error}: "exists" (new, but the file is there), "missing" (update, but it is
 * not), "same" (update with the content the repository already has), "github" (anything GitHub refused).
 * It creates one branch from the main branch's head, writes one file on it and asks for the merge. Nothing else.
 */
export async function openPullRequest({ file, mode, config }, { repo, appId, appKey, fetchFn, now }) {
  const base = `/repos/${repo.owner}/${repo.name}`;
  try {
    const jwt = await appJwt(appId, appKey, now);
    const installation = await gh(fetchFn, jwt, "GET", `${base}/installation`);
    if (installation.status !== 200) throw new Refusal("github");
    const grant = await gh(fetchFn, jwt, "POST", `/app/installations/${installation.data.id}/access_tokens`);
    if (grant.status !== 201) throw new Refusal("github");
    const token = grant.data.token;

    const head = await gh(fetchFn, token, "GET", `${base}/git/ref/heads/${repo.branch}`);
    if (head.status !== 200) throw new Refusal("github");
    const path = `configs/${file}`;
    const text = configFileText(config);
    const existing = await gh(fetchFn, token, "GET", `${base}/contents/${path}?ref=${repo.branch}`);
    if (existing.status !== 200 && existing.status !== 404) throw new Refusal("github");
    if (mode === "new" && existing.status === 200) throw new Refusal("exists");
    if (mode === "update" && existing.status === 404) throw new Refusal("missing");
    if (mode === "update" && utf8FromB64(existing.data.content).replace(/\r\n/g, "\n") === text) throw new Refusal("same");

    const stamp = new Date(now * 1000).toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
    const branch = `page/${file.slice(0, -5)}-${stamp}`;
    const ref = await gh(fetchFn, token, "POST", `${base}/git/refs`, { ref: `refs/heads/${branch}`, sha: head.data.object.sha });
    if (ref.status !== 201) throw new Refusal("github");
    const title = mode === "new" ? `Add configuration ${file}` : `Change configuration ${file}`;
    const put = await gh(fetchFn, token, "PUT", `${base}/contents/${path}`, {
      message: title,
      content: btoa(String.fromCharCode(...enc.encode(text))),
      branch,
      ...(mode === "update" ? { sha: existing.data.sha } : {}),
    });
    if (put.status !== 200 && put.status !== 201) throw new Refusal("github");
    const pull = await gh(fetchFn, token, "POST", `${base}/pulls`, {
      title,
      head: branch,
      base: repo.branch,
      // The repository is public: the submitter's address stays in the function's log, not here.
      body: `Submitted from the configuration page.\n\nName: ${config.name}\n\nAfter the merge, programmers that follow this file install it by themselves.`,
    });
    if (pull.status !== 201) throw new Refusal("github");
    return { url: pull.data.html_url };
  } catch (err) {
    return { error: err instanceof Refusal ? err.message : "github" };
  }
}
