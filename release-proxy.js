// GET /api/firmware/<tag>/<file>: passes a file of our own releases through. GitHub's downloads carry no CORS header, so the page
// cannot read them itself. Only a vN.N.N tag, only the known file names, only the repository of settings.js.
import { FILES, parseVersion } from "./firmware.js";
import { accessEmail } from "./save.js";

export const PREFIX = "/api/firmware/";

/** The GitHub address behind a request path, or null when the path is not one of ours. */
export function releaseFileUrl(pathname, repo) {
  if (!pathname.startsWith(PREFIX)) return null;
  const parts = pathname.slice(PREFIX.length).split("/");
  if (parts.length !== 2 || !parts[0].startsWith("v") || !parseVersion(parts[0].slice(1))) return null;
  if (!FILES.some((file) => file.name === parts[1])) return null;
  return `https://github.com/${repo.owner}/${repo.name}/releases/download/${parts[0]}/${parts[1]}`;
}

const refuse = (status, error) =>
  new Response(JSON.stringify({ error }), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });

export async function releaseFile(request, { repo, team, aud, fetchFn, now }) {
  if (request.method !== "GET") return refuse(405, "method");
  const email = await accessEmail(request.headers.get("Cf-Access-Jwt-Assertion") ?? "", { team, aud, fetchFn, now });
  if (!email) return refuse(403, "access");
  const url = releaseFileUrl(new URL(request.url).pathname, repo);
  if (!url) return refuse(404, "file");
  let upstream;
  try {
    upstream = await fetchFn(url, { headers: { "User-Agent": "esc-configs-page" } });
  } catch {
    return refuse(502, "github");
  }
  if (!upstream.ok) return refuse(upstream.status === 404 ? 404 : 502, "github");
  return new Response(upstream.body, {
    headers: { "Content-Type": "application/octet-stream", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
  });
}
