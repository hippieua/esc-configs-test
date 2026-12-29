// The Cloudflare Worker behind esc-config.zodiacsys.net: serves the page files, answers POST /api/save and passes the
// firmware files of our releases through (GET /api/firmware/<tag>/<file>).
// The logic is in save.js and release-proxy.js, with tests; this file only connects it to the request and the Worker's settings.
import model from "./models/skywalker-120a-v2.json";
import { PREFIX, releaseFile } from "./release-proxy.js";
import { accessEmail, checkSaveRequest, openPullRequest } from "./save.js";
import { REPO } from "./settings.js";

const MAX_BODY = 4096;

function reply(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
}

async function save(request, env) {
  if (request.method !== "POST") return reply(405, { error: "method" });
  const now = Math.floor(Date.now() / 1000);
  const email = await accessEmail(request.headers.get("Cf-Access-Jwt-Assertion") ?? "", {
    team: env.ACCESS_TEAM, aud: env.ACCESS_AUD, fetchFn: fetch, now,
  });
  if (!email) return reply(403, { error: "access" });
  const text = await request.text();
  if (text.length > MAX_BODY) return reply(413, { error: "syntax" });
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    return reply(400, { error: "syntax" });
  }
  const checked = checkSaveRequest(body, model);
  if (checked.error) return reply(400, checked);
  if (!env.GITHUB_APP_ID || !env.GITHUB_APP_KEY) return reply(503, { error: "setup" });
  const result = await openPullRequest(checked, {
    repo: REPO, appId: env.GITHUB_APP_ID, appKey: env.GITHUB_APP_KEY, fetchFn: fetch, now,
  });
  console.log(JSON.stringify({ save: checked.file, mode: checked.mode, by: email, result })); // who asked: in the log only
  return reply(result.error ? (result.error === "github" ? 502 : 409) : 200, result);
}

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (pathname === "/api/save") return save(request, env);
    if (pathname.startsWith(PREFIX)) {
      return releaseFile(request, {
        repo: REPO, team: env.ACCESS_TEAM, aud: env.ACCESS_AUD, fetchFn: (...args) => fetch(...args), now: Math.floor(Date.now() / 1000),
      });
    }
    return env.ASSETS.fetch(request);
  },
};
