import {
  SHORT_LINK_ID_RE,
  buildShortLinkUrl,
  hashCanonicalPayload,
} from "../src/lib/short-link.js";

// Private-host transport only. Grant verification and the legacy handler stay unchanged.
export const PRIVATE_HOSTNAME = "grant.jamesmiller.blog";
export const PRIVATE_ORIGIN = `https://${PRIVATE_HOSTNAME}`;
export const CSP =
  "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const API_PREFIX = "/api/github";
export const API_MAX_BYTES = 256 * 1024;
// JAM-428: the changed-file pages carry upstream diff bodies ("patch" fields) that
// the projection strips only after reading. 100 files with a few KB of diff each
// exceed the generic 256-KiB cap, so the files route reads with its own bound;
// anything beyond it still fails closed (502), never silently truncates.
export const API_FILES_MAX_BYTES = 4 * 1024 * 1024;
export const API_PER_IP = 90;
export const API_GLOBAL = 300;
const hits = new Map();
let total = { window: 0, count: 0 };
export function resetApiLimits() {
  hits.clear();
  total = { window: 0, count: 0 };
}

function apiLimited(request, now) {
  const window = Math.floor(now / 60_000);
  if (total.window !== window) total = { window, count: 0 };
  total.count += 1;
  if (total.count > API_GLOBAL) return true;
  const ip = request.headers.get("CF-Connecting-IP") ?? "unknown";
  let hit = hits.get(ip);
  if (!hit || hit.window !== window) {
    if (hits.size >= 10_000) hits.clear();
    hit = { window, count: 0 };
    hits.set(ip, hit);
  }
  hit.count += 1;
  return hit.count > API_PER_IP;
}

async function boundedJson(upstream, maxBytes = API_MAX_BYTES) {
  if (Number(upstream.headers.get("Content-Length")) > maxBytes) {
    await upstream.body?.cancel();
    throw new Error("upstream too large");
  }
  const reader = upstream.body?.getReader();
  if (!reader) throw new Error("empty upstream");
  const chunks = [];
  let bytes = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) throw new Error("upstream too large");
      chunks.push(value);
    }
    const joined = new Uint8Array(bytes);
    let offset = 0;
    for (const chunk of chunks) {
      joined.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return JSON.parse(new TextDecoder().decode(joined));
  } finally {
    await reader.cancel();
  }
}
// JAM-428: the grant page also reads a PR's changed files (paginated) and the
// locked-paths list from the default branch. Both stay read-only, fixed-shape and
// bounded; nothing else about the proxy changes.
const PUBLIC_READ =
  /^\/repos\/JamesMillerBlog\/(?:agent-tools|blog)\/(?:pulls\/[1-9]\d*|commits\/[a-f0-9]{40}\/check-runs|pulls\/[1-9]\d*\/files|contents\/\.sdlc\/protected-paths)$/;

function response(body, status = 200) {
  return new Response(body, {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}

function secured(result) {
  const headers = new Headers(result.headers);
  for (const name of [...headers.keys()]) {
    if (name.startsWith("access-control-") || name === "set-cookie")
      headers.delete(name);
  }
  headers.set("Content-Security-Policy", CSP);
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "no-referrer");
  // Assets include configuration and personalized Access gating. No shared browser cache.
  headers.set("Cache-Control", "no-store");
  return new Response(result.body, { status: result.status, headers });
}

async function publicGithub(request, url, fetchFn, now, githubToken) {
  const path = url.pathname.slice(API_PREFIX.length);
  const filesQuery = /^\?per_page=100&page=(?:[1-9]|[12]\d|30)$/.exec(url.search);
  const validQuery =
    url.search === "" ||
    (path.endsWith("/check-runs") && url.search === "?per_page=100") ||
    (path.endsWith("/files") && filesQuery !== null) ||
    (path.endsWith("/.sdlc/protected-paths") && url.search === "?ref=main");
  if (!PUBLIC_READ.test(path) || !validQuery)
    return response('{"error":"not_found"}', 404);
  if (request.method !== "GET")
    return response('{"error":"method_not_allowed"}', 405);
  if (apiLimited(request, now))
    return response('{"error":"rate_limited"}', 429);
  // Fixed public, read-only routes. No forwarding cookies, authorization, URLs, or
  // browser headers from the browser; never expose the relay App token or create a
  // general proxy. Anonymous GitHub calls from Cloudflare's shared egress IPs hit the
  // 60/h limit (403), so reads use a request-scoped installation token minted by the
  // Worker. The token never leaves this function: only projected fields are returned.
  const headers = {
    Accept: "application/vnd.github+json",
    "User-Agent": "sdlc-grant-page",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  if (githubToken) {
    const token = await githubToken(path.split("/").slice(2, 4).join("/"));
    if (typeof token !== "string" || !token)
      return response('{"error":"github_unavailable"}', 502);
    headers.Authorization = `Bearer ${token}`;
  }
  // Workers reject redirect "error" without a compatibility flag (TypeError), which
  // made every read fail. "manual" plus the ok check below refuses redirects too.
  const upstream = await fetchFn(`https://api.github.com${path}${url.search}`, {
    method: "GET",
    headers,
    redirect: "manual",
    signal: AbortSignal.timeout(8000),
  });
  if (!upstream.ok) {
    await upstream.body?.cancel();
    return response(
      '{"error":"github_unavailable"}',
      upstream.status === 404 ? 404 : 502,
    );
  }
  const data = await boundedJson(upstream, path.endsWith("/files") ? API_FILES_MAX_BYTES : API_MAX_BYTES);
  // Project only fields the page reads. Never forward response headers, arbitrary
  // JSON fields, pagination links, upstream error bodies or credential material.
  const text = (value) =>
    typeof value === "string" ? value.slice(0, 512) : "";
  const int = (value) =>
    typeof value === "number" && Number.isSafeInteger(value) && value >= 0
      ? Math.min(value, 100000)
      : 0;
  const sha40 = (value) =>
    typeof value === "string" && /^[a-f0-9]{40}$/.test(value) ? value : null;
  const projected = path.endsWith("/check-runs")
    ? {
        check_runs: (Array.isArray(data?.check_runs) ? data.check_runs : [])
          .slice(0, 100)
          .map((run) => ({
            id:
              typeof run?.id === "number" && Number.isSafeInteger(run.id)
                ? run.id
                : null,
            name: text(run?.name),
            conclusion: text(run?.conclusion),
            status: text(run?.status),
            started_at: text(run?.started_at),
            completed_at: text(run?.completed_at),
          })),
      }
    : path.endsWith("/files")
      ? (Array.isArray(data) ? data : [])
          .slice(0, 100)
          .map((file) => ({
            // Diff bodies and any other upstream field never leave the Worker.
            filename: text(file?.filename),
            status: text(file?.status),
            sha: sha40(file?.sha),
            additions: int(file?.additions),
            deletions: int(file?.deletions),
            ...(typeof file?.previous_filename === "string"
              ? { previous_filename: text(file?.previous_filename) }
              : {}),
          }))
      : path.endsWith("/.sdlc/protected-paths")
        ? {
            encoding: text(data?.encoding),
            content:
              typeof data?.content === "string"
                ? data.content.slice(0, 65536)
                : "",
          }
        : {
            title: text(data?.title),
            state: text(data?.state),
            merged: data?.merged === true,
            draft: data?.draft === true,
            head: { sha: text(data?.head?.sha) },
          };
  return response(JSON.stringify(projected));
}

const SHORT_LINK_CREATE_PATH = "/api/short-link/create";
const SHORT_LINK_PREFIX = "/api/short-link/";
const PLAN_RECORD_PATH = "/api/plan-record";
const SHORT_LINK_TTL_SECONDS = 86400;
export const SHORT_LINK_MAX_PAYLOAD_BYTES = 128 * 1024;
// Allow worst-case 6x JSON escaping expansion plus JSON wrapper overhead on the raw POST body
// while keeping the decoded UTF-8 payload byte limit unchanged.
export const SHORT_LINK_MAX_RAW_BODY_BYTES =
  6 * SHORT_LINK_MAX_PAYLOAD_BYTES + 1024;

function randomShortLinkId() {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function readBoundedText(request, maxBytes) {
  const declared = Number(request.headers.get("Content-Length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await request.body?.cancel();
    return null;
  }
  const reader = request.body?.getReader();
  if (!reader) return "";
  const chunks = [];
  let bytes = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
    const joined = new Uint8Array(bytes);
    let offset = 0;
    for (const chunk of chunks) {
      joined.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return new TextDecoder("utf-8", { fatal: true }).decode(joined);
  } catch {
    return undefined;
  }
}

async function handleShortLinkCreate(request, env) {
  if (request.method !== "POST")
    return response('{"error":"method_not_allowed"}', 405);
  if (!env?.SHORT_LINKS)
    return response('{"error":"short_links_unavailable"}', 503);
  const rawBody = await readBoundedText(request, SHORT_LINK_MAX_RAW_BODY_BYTES);
  if (rawBody === null) return response('{"error":"payload_too_large"}', 413);
  if (rawBody === undefined) return response('{"error":"invalid_body"}', 400);
  let parsed;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return response('{"error":"invalid_json"}', 400);
  }
  const mode = parsed?.mode;
  const payload = parsed?.payload;
  if (
    (mode !== "single" && mode !== "batch") ||
    typeof payload !== "string" ||
    payload.length === 0
  ) {
    return response('{"error":"invalid_short_link_request"}', 400);
  }
  const payloadBytes = new TextEncoder().encode(payload).byteLength;
  if (payloadBytes > SHORT_LINK_MAX_PAYLOAD_BYTES) {
    return response('{"error":"payload_too_large"}', 413);
  }
  const hash = await hashCanonicalPayload(payload);
  const id = randomShortLinkId();
  await env.SHORT_LINKS.put(`short:${id}`, payload, {
    expirationTtl: SHORT_LINK_TTL_SECONDS,
  });
  const url = buildShortLinkUrl({ origin: PRIVATE_ORIGIN, mode, id, hash });
  return response(JSON.stringify({ id, hash, url }), 200);
}

async function handleShortLinkGet(request, url, env) {
  if (request.method !== "GET")
    return response('{"error":"method_not_allowed"}', 405);
  if (!env?.SHORT_LINKS)
    return response('{"error":"short_links_unavailable"}', 503);
  const id = url.pathname.slice(SHORT_LINK_PREFIX.length);
  if (!SHORT_LINK_ID_RE.test(id))
    return response('{"error":"not_found"}', 404);
  const payload = await env.SHORT_LINKS.get(`short:${id}`);
  if (payload === null || payload === undefined)
    return response('{"error":"not_found"}', 404);
  return response(payload, 200);
}

export async function serveRequest(request, env, deps = {}) {
  try {
    const url = new URL(request.url);
    // Alternate Worker hostnames are disabled in wrangler too. Defense in depth:
    // no route (including assets) is served from workers.dev/preview aliases.
    if (url.origin !== PRIVATE_ORIGIN)
      return secured(response('{"error":"wrong_host"}', 404));
    let result;
    if (url.pathname === "/grant") {
      result = await deps.grant(request, {
        ...env,
        ALLOWED_ORIGIN: PRIVATE_ORIGIN,
      });
    } else if (url.pathname === SHORT_LINK_CREATE_PATH) {
      result = await handleShortLinkCreate(request, env);
    } else if (url.pathname === PLAN_RECORD_PATH) {
      result = deps.planRecord
        ? await deps.planRecord(request, env)
        : response('{"error":"plan_record_unavailable"}', 503);
    } else if (url.pathname.startsWith(SHORT_LINK_PREFIX)) {
      result = await handleShortLinkGet(request, url, env);
    } else if (url.pathname.startsWith(API_PREFIX + "/")) {
      result = await publicGithub(
        request,
        url,
        deps.fetch ?? globalThis.fetch,
        deps.now?.() ?? Date.now(),
        deps.githubToken,
      );
    } else if (request.method === "GET" || request.method === "HEAD") {
      if (env?.ASSETS) {
        const assetRequest =
          url.pathname === "/"
            ? new Request(new URL(`/index.html${url.search}`, url), {
                method: request.method,
                headers: request.headers,
              })
            : request;
        result = await env.ASSETS.fetch(assetRequest);
      } else {
        result = response('{"error":"assets_unavailable"}', 503);
      }
    } else {
      result = response('{"error":"method_not_allowed"}', 405);
    }
    return secured(result);
  } catch {
    // No exception bodies, upstream responses, cookies or credential material in logs.
    return secured(response('{"error":"upstream_unavailable"}', 502));
  }
}
