// Remote metadata only. No PR checkout, shell commands, cache fallback or secret logging.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { ALLOWED_REPOS } from "./grant.js";
import { approvedContract } from "./contract-grant.js";
import { LOCKED, parseContract, preworkMessage } from "./proof-contract.js";
const exec = promisify(execFile);
/** Honest rate-limit failure from requireApprovedContract: callers must rethrow it
 * instead of collapsing it into the misleading "no approved contract" text. */
export class ContractMetadataError extends Error {}
/** Message boundedJSON uses for every metadata-layer failure (HTTP or network). */
const METADATA_UNAVAILABLE = "trusted contract metadata unavailable";
/** True when the error came from the metadata layer (boundedJSON), not from
 * ticket parsing or grant approval. */
export function isMetadataFailure(error) {
  return error instanceof Error && error.message === METADATA_UNAVAILABLE;
}
/** Honest explanation for an authenticated metadata failure. Fixed text: the
 * token value itself is never included. 401 means GitHub rejected the token
 * (wrong, expired or revoked); 403/429 mean rate limits or missing access;
 * any other HTTP status is reported by number. */
export function metadataFailureText(error, ticket) {
  const status = Number.isInteger(error?.status) ? error.status : 0;
  const detail =
    status === 401
      ? "trusted contract metadata refused with HTTP 401; SDLC_GH_TOKEN may be wrong or expired"
      : status === 403 || status === 429
        ? `trusted contract metadata refused with HTTP ${status}; SDLC_GH_TOKEN may be rate-limited or lack access`
        : status
          ? `trusted contract metadata refused with HTTP ${status}`
          : METADATA_UNAVAILABLE;
  return ticket
    ? `ticket ${ticket} approved-contract check unavailable: ${detail}`
    : detail;
}
/** ONLY SDLC_GH_TOKEN is honoured (never GH_TOKEN/GITHUB_TOKEN or gh login).
 * Loose shape validation: a malformed value is ignored, never sent and never echoed.
 * Printable ASCII only: native fetch header encoding rejects characters above 0xFF,
 * so a non-ASCII token must behave as absent rather than fail the metadata call. */
const GH_TOKEN_SHAPE = /^[\x21-\x7e]{1,4096}$/;
export function sdlcGhToken(value) {
  return typeof value === "string" && GH_TOKEN_SHAPE.test(value) ? value : "";
}
/** @param {{SDLC_GH_TOKEN?: string}} [env] */
export function ghTokenFromEnv(env = process.env) {
  return sdlcGhToken(env?.SDLC_GH_TOKEN);
}
export async function boundedJSON(
  url,
  init = {},
  fetcher = fetch,
  limit = 2 * 1024 * 1024,
) {
  try {
    const response = await fetcher(url, {
      ...init,
      redirect: "error",
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) {
      // Message stays exactly today's text; status lets token-aware callers report honestly.
      const error = new Error(METADATA_UNAVAILABLE);
      error.status = response.status;
      throw error;
    }
    if (!response.body) throw new Error(METADATA_UNAVAILABLE);
    const contentType = response.headers?.get?.("content-type") ?? "";
    if (!/\bapplication\/json\b/i.test(contentType)) throw new Error();
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > limit) throw new Error();
      chunks.push(Buffer.from(chunk));
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch (error) {
    // Rethrow only errors this function produced itself; anything a custom
    // fetcher threw (even with a numeric .status) is redacted so raw request,
    // header or token details can never leak through the message.
    if (
      error instanceof Error &&
      error.message === METADATA_UNAVAILABLE &&
      Number.isInteger(error.status)
    )
      throw error;
    throw new Error(METADATA_UNAVAILABLE);
  }
}
export function githubContractAPI(token = "", fetcher = fetch) {
  // Sanitize here too so a caller passing a raw env value cannot smuggle a
  // malformed token into the Authorization header.
  const bearer = sdlcGhToken(token);
  return (path) => {
    if (!path.startsWith("/repos/") || /[\r\n]/.test(path))
      throw new Error("invalid GitHub metadata path");
    return boundedJSON(
      `https://api.github.com${path}`,
      {
        headers: {
          Accept: "application/vnd.github+json",
          "User-Agent": "sdlc-contract",
          ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
        },
      },
      fetcher,
    );
  };
}
export async function pages(api, path, maxPages = 20) {
  const all = [];
  for (let page = 1; page <= maxPages; page++) {
    const list = await api(
      `${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`,
    );
    if (!Array.isArray(list) || list.length > 100)
      throw new Error("invalid GitHub metadata page");
    all.push(...list);
    if (list.length < 100) return all;
  }
  throw new Error(
    "GitHub metadata pagination incomplete; refusing truncated authority",
  );
}
function isValidPlannerCredential(cred) {
  if (!cred || typeof cred !== "object" || Array.isArray(cred)) return false;
  if (cred.v !== 1) return false;
  if (typeof cred.keyId !== "string" || !cred.keyId.trim()) return false;
  const jwk = cred.publicKeyJwk;
  if (
    !jwk ||
    typeof jwk !== "object" ||
    jwk.kty !== "EC" ||
    jwk.crv !== "P-256" ||
    typeof jwk.x !== "string" ||
    typeof jwk.y !== "string" ||
    jwk.d !== undefined ||
    (jwk.alg !== undefined && jwk.alg !== "ES256")
  ) {
    return false;
  }
  return true;
}
async function baseFile(api, repo, ref, path, json = true) {
  const file = await api(
    `/repos/${repo}/contents/${path}?ref=${encodeURIComponent(ref)}`,
  );
  if (
    file?.type !== "file" ||
    file.encoding !== "base64" ||
    typeof file.content !== "string" ||
    file.content.length > 100000
  )
    throw new Error("trusted base configuration unreadable");
  const text = Buffer.from(file.content, "base64").toString("utf8");
  if (!json) return text;
  try {
    return JSON.parse(text);
  } catch {
    throw new Error("trusted base configuration malformed");
  }
}
export async function contractAuthority(
  repo,
  { api, base, token } = {},
) {
  if (!ALLOWED_REPOS.includes(repo))
    throw new Error("unsupported contract repository");
  const caller = api || githubContractAPI(sdlcGhToken(token));
  if (!base) {
    const repository = await caller(`/repos/${repo}`);
    if (
      repository.full_name !== repo ||
      typeof repository.default_branch !== "string"
    )
      throw new Error("repository metadata invalid");
    const commit = await caller(
      `/repos/${repo}/commits/${encodeURIComponent(repository.default_branch)}`,
    );
    base = commit.sha;
  }
  if (!/^[a-f0-9]{40}$/.test(base ?? ""))
    throw new Error("trusted contract base invalid");
  const config = await baseFile(caller, repo, base, "rules/contract-grants.json");
  if (
    Object.keys(config ?? {})
      .sort()
      .join(",") !== "ledgerIssue,v" ||
    config.v !== 1 ||
    !Number.isSafeInteger(config.ledgerIssue) ||
    config.ledgerIssue < 1
  )
    throw new Error("trusted contract ledger not provisioned");
  const credential = await baseFile(
    caller,
    repo,
    base,
    "rules/grant-credential.json",
  );
  let plannerCredential = null;
  let plannerCredentialError = null;
  try {
    const candidate = await baseFile(
      caller,
      repo,
      base,
      "rules/planner-credential.json",
    );
    if (isValidPlannerCredential(candidate)) {
      plannerCredential = candidate;
    }
  } catch (error) {
    plannerCredential = null;
    if (isMetadataFailure(error) && error?.status !== 404) {
      plannerCredentialError = error;
    }
  }
  const protectedText = await baseFile(
    caller,
    repo,
    base,
    ".sdlc/protected-paths",
    false,
  );
  const locked = protectedText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"));
  if (
    !locked.length ||
    locked.some((line) => /\s|\\|^\/|(?:^|\/)\.\.(?:\/|$)/.test(line))
  )
    throw new Error("trusted protected paths malformed");
  const issue = await caller(`/repos/${repo}/issues/${config.ledgerIssue}`);
  if (issue?.number !== config.ledgerIssue || issue.pull_request)
    throw new Error("contract ledger is not the designated issue");
  const comments = await pages(
    caller,
    `/repos/${repo}/issues/${config.ledgerIssue}/comments`,
  );
  return {
    base,
    config,
    credential,
    plannerCredential,
    ...(plannerCredentialError ? { plannerCredentialError } : {}),
    locked: [...new Set([...LOCKED, ...locked])],
    comments,
  };
}
export async function readLinearContract(ticket, token, fetcher = fetch) {
  if (!token) throw new Error("contract unavailable");
  const data = await boundedJSON(
    "https://api.linear.app/graphql",
    {
      method: "POST",
      headers: { Authorization: token, "Content-Type": "application/json" },
      body: JSON.stringify({
        query:
          "query ProofContract($ticket: String!) { issue(id: $ticket) { identifier description archivedAt trashed } }",
        variables: { ticket },
      }),
    },
    fetcher,
  );
  if (
    data.errors?.length ||
    data.data?.issue?.identifier !== ticket ||
    data.data?.issue?.archivedAt != null ||
    data.data?.issue?.trashed === true ||
    typeof data.data.issue.description !== "string"
  )
    throw new Error("contract unavailable");
  return data.data.issue.description;
}
export async function readLinearViaOrca(
  ticket,
  { env = process.env, execute = exec } = {},
) {
  try {
    const cli =
      env.ORCA_CLI_COMMAND ||
      (process.platform === "linux" ? "orca-ide" : "orca");
    // The token is only for GitHub metadata calls; never hand it to children.
    const childEnv = { ...env };
    delete childEnv.SDLC_GH_TOKEN;
    const { stdout } = await execute(
      cli,
      ["linear", "issue", ticket, "--json"],
      { timeout: 30000, maxBuffer: 2 * 1024 * 1024, env: childEnv },
    );
    const data = JSON.parse(stdout);
    if (
      !data.ok ||
      data.result?.meta?.partial ||
      data.result?.issue?.identifier !== ticket ||
      typeof data.result.issue.description !== "string"
    )
      throw new Error();
    return data.result.issue.description;
  } catch {
    throw new Error("contract unavailable from live Orca Linear read");
  }
}
export async function requireApprovedContract(
  { repo, ticket, env = process.env, token },
  dependencies = {},
) {
  // Only SDLC_GH_TOKEN, loosely validated; malformed values behave as absent.
  const bearer = sdlcGhToken(token !== undefined ? token : env?.SDLC_GH_TOKEN);
  try {
    const description = await (
      dependencies.readLinear || ((id) => readLinearViaOrca(id, { env }))
    )(ticket);
    const authority = await (dependencies.authority || contractAuthority)(
      repo,
      { token: bearer },
    );
    const parsed = parseContract(ticket, description, authority.locked);
    const approval = approvedContract(
      authority.comments,
      authority.credential,
      {
        repo,
        ticket,
        hash: parsed.hash,
        ...(parsed.contract.plannerTests
          ? { plannerTests: parsed.contract.plannerTests }
          : {}),
      },
      (dependencies.now || Date.now)(),
      { plannerCredential: authority.plannerCredential },
    );
    if (!approval) {
      if (authority.plannerCredentialError)
        throw authority.plannerCredentialError;
      throw new Error();
    }
    return { ...parsed, approval };
  } catch (error) {
    // Honest failure when an authenticated metadata call was refused or failed
    // (401 bad credentials, 403/429 rate limit, any other HTTP status, or a
    // network failure); without a token today's not-approved text stays exactly
    // unchanged, and ticket/grant failures keep their own messages.
    if (bearer && isMetadataFailure(error))
      throw new ContractMetadataError(metadataFailureText(error, ticket));
    throw new Error(preworkMessage(ticket));
  }
}
