import { readFile } from "node:fs/promises";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { failure, success } from "../lib/json.js";
import { parseContract, TICKET } from "../lib/proof-contract.js";
import {
  CONTRACT_BATCH_PREFIX,
  MAX_BATCH_CONTRACTS,
  compareBatchEntries,
  validateBatchScope,
} from "../lib/contract-format.js";
import {
  MAX_CONTRACT_GRANT_LINE_BYTES,
  estimateMaterializedGrantBytes,
} from "../lib/contract-grant.js";
import {
  contractAuthority,
  ghTokenFromEnv,
  isMetadataFailure,
  metadataFailureText,
} from "../lib/contract-authority.js";
import { ALLOWED_REPOS } from "../lib/grant.js";
import { SHORT_LINK_ID_RE, hashCanonicalPayload } from "../lib/short-link.js";
const APPROVAL_ORIGIN = "https://grant.jamesmiller.blog";
const SHORT_LINK_TIMEOUT_MS = 10_000;
export const MAX_BATCH_FRAGMENT_LENGTH = 160000;
// Relay POST /grant rejects bodies > 16384 bytes (HTTP 413, relay/worker.js MAX_BODY_BYTES),
// and parseContractBatchGrant / parseContractGrant reject lines > MAX_CONTRACT_GRANT_LINE_BYTES.
// Reserve space inside the 16384-byte limit for:
//   - WebAuthn assertion fields in the signed batch line (credId, authenticatorData, clientDataJSON, signature)
//   - JSON request wrapper `{"line":"..."}` (~12 bytes)
//   - Actual worst-case materialized per-entry sdlc-contract-grant-v1 line (which duplicates
//     each entry's plannerTests at top level alongside batchEntries and adds batchHash/batchScope/mergeGrant).
export const MAX_BATCH_GRANT_BODY_BYTES = MAX_CONTRACT_GRANT_LINE_BYTES;
const ESTIMATED_ASSERTION_OVERHEAD_BYTES = 1024;
const exec = promisify(execFile);
/** Child processes never inherit SDLC_GH_TOKEN or Cloudflare Access service-token
 * credentials: they are only for our own fetch calls, never for git, browsers or other tools. */
function scrubEnv(env = process.env) {
  const childEnv = { ...env };
  delete childEnv.SDLC_GH_TOKEN;
  delete childEnv.SDLC_ACCESS_CLIENT_ID;
  delete childEnv.SDLC_ACCESS_CLIENT_SECRET;
  return childEnv;
}

export async function createShortLink({
  mode,
  payload,
  relayUrl,
  env = {},
  fetchFn = globalThis.fetch,
  allowFallbackFragment = false,
}) {
  let parsedRelayUrl;
  try {
    parsedRelayUrl = new URL(String(relayUrl ?? ""));
  } catch {
    parsedRelayUrl = null;
  }
  if (!parsedRelayUrl || parsedRelayUrl.protocol !== "https:") {
    if (allowFallbackFragment) return null;
    throw new Error(
      "SDLC_RELAY_URL must use https: before sending Access credentials (pass --allow-fallback-fragment or unset SDLC_RELAY_URL to use #fragment)",
    );
  }
  const clientId =
    typeof env?.SDLC_ACCESS_CLIENT_ID === "string"
      ? env.SDLC_ACCESS_CLIENT_ID.trim()
      : "";
  const clientSecret =
    typeof env?.SDLC_ACCESS_CLIENT_SECRET === "string"
      ? env.SDLC_ACCESS_CLIENT_SECRET.trim()
      : "";
  if (!clientId || !clientSecret) {
    if (allowFallbackFragment) return null;
    throw new Error(
      "SDLC_ACCESS_CLIENT_ID and SDLC_ACCESS_CLIENT_SECRET are required for short-link creation when SDLC_RELAY_URL is set (pass --allow-fallback-fragment or unset SDLC_RELAY_URL to use #fragment)",
    );
  }
  const baseUrl = parsedRelayUrl.href.replace(/\/+$/, "");
  const controller = new AbortController();
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error("Relay short-link request timed out");
      controller.abort(err);
      reject(err);
    }, SHORT_LINK_TIMEOUT_MS);
  });
  let res;
  let data;
  try {
    try {
      res = await Promise.race([
        fetchFn(`${baseUrl}/api/short-link/create`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "CF-Access-Client-Id": clientId,
            "CF-Access-Client-Secret": clientSecret,
          },
          body: JSON.stringify({ mode, payload }),
          redirect: "manual",
          signal: controller.signal,
        }),
        deadline,
      ]);
    } catch {
      if (allowFallbackFragment) return null;
      throw new Error(
        controller.signal.aborted
          ? "Relay short-link request timed out (pass --allow-fallback-fragment or unset SDLC_RELAY_URL to use #fragment)"
          : "Relay short-link request failed (pass --allow-fallback-fragment or unset SDLC_RELAY_URL to use #fragment)",
      );
    }
    if (!res || (res.status >= 300 && res.status < 400)) {
      if (allowFallbackFragment) return null;
      throw new Error(
        "Relay refused short-link request with a redirect/Access challenge (check service token or pass --allow-fallback-fragment or unset SDLC_RELAY_URL to use #fragment)",
      );
    }
    if (!res.ok) {
      if (allowFallbackFragment) return null;
      throw new Error(
        `Relay short-link creation failed with HTTP ${res.status} (pass --allow-fallback-fragment or unset SDLC_RELAY_URL to use #fragment)`,
      );
    }
    try {
      data = await Promise.race([res.json(), deadline]);
    } catch {
      if (allowFallbackFragment) return null;
      throw new Error(
        controller.signal.aborted
          ? "Relay short-link request timed out (pass --allow-fallback-fragment or unset SDLC_RELAY_URL to use #fragment)"
          : "Relay short-link response was not valid JSON (pass --allow-fallback-fragment or unset SDLC_RELAY_URL to use #fragment)",
      );
    }
  } finally {
    clearTimeout(timer);
  }
  if (typeof data?.url !== "string" || !data.url) {
    if (allowFallbackFragment) return null;
    throw new Error(
      "Relay short-link response omitted url (pass --allow-fallback-fragment or unset SDLC_RELAY_URL to use #fragment)",
    );
  }
  const expectedKind = mode === "batch" ? "contract-batch" : "contract";
  let returnedUrl;
  try {
    returnedUrl = new URL(data.url);
  } catch {
    returnedUrl = null;
  }
  const expectedHash = await hashCanonicalPayload(payload);
  const validReturnedUrl =
    returnedUrl !== null &&
    returnedUrl.origin === APPROVAL_ORIGIN &&
    returnedUrl.pathname === "/" &&
    returnedUrl.hash === "" &&
    returnedUrl.searchParams.size === 3 &&
    returnedUrl.searchParams.getAll("kind").length === 1 &&
    returnedUrl.searchParams.getAll("id").length === 1 &&
    returnedUrl.searchParams.getAll("h").length === 1 &&
    returnedUrl.searchParams.get("kind") === expectedKind &&
    SHORT_LINK_ID_RE.test(returnedUrl.searchParams.get("id") ?? "") &&
    returnedUrl.searchParams.get("h") === expectedHash;
  if (!validReturnedUrl) {
    if (allowFallbackFragment) return null;
    throw new Error(
      "Relay short-link response url did not match the submitted payload (pass --allow-fallback-fragment or unset SDLC_RELAY_URL to use #fragment)",
    );
  }
  return data.url;
}
async function input(path) {
  if (path !== "-") {
    const bytes = await readFile(path);
    if (bytes.length > 2 * 1024 * 1024)
      throw new Error("ticket export oversized");
    return bytes.toString("utf8");
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > 2 * 1024 * 1024) throw new Error("ticket export oversized");
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString("utf8");
}
async function openPage(url) {
  const command = process.platform === "darwin" ? "open" : "xdg-open";
  await new Promise((resolve, reject) => {
    const child = spawn(command, [url], {
      stdio: "ignore",
      env: scrubEnv(process.env),
    });
    child.once("error", () =>
      reject(new Error("browser could not open; use approval URL")),
    );
    child.once("close", (code) =>
      code === 0
        ? resolve()
        : reject(new Error("browser could not open; use approval URL")),
    );
  });
}
function parseTicketExport(exported, expectedTicket) {
  let description = exported;
  let ticket = expectedTicket;
  if (typeof exported === "string" && exported.trimStart().startsWith("{")) {
    let value;
    try {
      value = JSON.parse(exported);
    } catch {
      throw new Error("ticket export is invalid JSON");
    }
    if (value?.result?.meta?.partial === true || value?.meta?.partial === true)
      throw new Error("ticket export is partial; fetch the full ticket before prework");
    const issue = value?.result?.issue || value?.issue || value;
    if (expectedTicket && issue.identifier !== expectedTicket)
      throw new Error("ticket export identity differs");
    if (!TICKET.test(issue.identifier ?? "") || typeof issue.description !== "string")
      throw new Error("ticket export identity differs");
    ticket = issue.identifier;
    description = issue.description;
  } else if (exported && typeof exported === "object") {
    if (exported?.result?.meta?.partial === true || exported?.meta?.partial === true)
      throw new Error("ticket export is partial; fetch the full ticket before prework");
    const issue = exported?.result?.issue || exported?.issue || exported;
    ticket = issue.identifier ?? issue.ticket ?? expectedTicket;
    description = issue.description;
    if (!TICKET.test(ticket ?? "") || typeof description !== "string")
      throw new Error("ticket export identity differs");
  }
  return { ticket, description };
}
function batchFragment(payload) {
  return `#${Buffer.from(JSON.stringify(payload)).toString("base64url")}`;
}
function estimateSignedBatchBodyBytes(entries, scope, exp) {
  const signedEntries = entries.map((item) => {
    const entry = { repo: item.repo, ticket: item.ticket, hash: item.hash };
    if (Array.isArray(item.plannerTests)) entry.plannerTests = item.plannerTests;
    return entry;
  });
  const payload = {
    kind: "contract-batch",
    scope,
    // At least one flag must be true for validateBatchPermissions; "false" is 1 byte longer
    // than "true" in JSON, so one-true/two-false is worst-case for valid permissions.
    permissions: {
      approvePlans: true,
      plannerAmendments: false,
      mergeWhenReady: false,
    },
    entries: signedEntries,
    approvedAt: exp,
    exp,
  };
  const encodedLen = Buffer.from(JSON.stringify(payload)).toString("base64url").length;
  const lineBytes = CONTRACT_BATCH_PREFIX.length + 1 + encodedLen;
  const jsonWrapperBytes = 12; // {"line":"..."}
  const batchBodyBytes =
    lineBytes + jsonWrapperBytes + ESTIMATED_ASSERTION_OVERHEAD_BYTES;
  const placeholderBatch = {
    ...payload,
    credId: "",
    authenticatorData: "",
    clientDataJSON: "",
    signature: "",
  };
  let maxMaterializedBytes = 0;
  for (const entry of signedEntries) {
    const materializedBytes = estimateMaterializedGrantBytes(
      placeholderBatch,
      entry,
      ESTIMATED_ASSERTION_OVERHEAD_BYTES,
    );
    if (materializedBytes > maxMaterializedBytes) {
      maxMaterializedBytes = materializedBytes;
    }
  }
  return Math.max(batchBodyBytes, maxMaterializedBytes);
}
export function buildBatchApprovalUrls(
  items,
  {
    scope,
    exp = new Date(Date.now() + 23 * 3600000).toISOString(),
    maxFragmentChars = MAX_BATCH_FRAGMENT_LENGTH,
    maxEntries = MAX_BATCH_CONTRACTS,
    maxGrantBodyBytes = MAX_BATCH_GRANT_BODY_BYTES,
  } = {},
) {
  if (!Array.isArray(items) || !items.length)
    throw new Error("batch requires at least one contract");
  if (!Number.isSafeInteger(maxEntries) || maxEntries < 1)
    throw new Error("invalid maxEntries");
  if (!Number.isSafeInteger(maxFragmentChars) || maxFragmentChars < 1)
    throw new Error("invalid maxFragmentChars");
  const sorted = items
    .map((item) => {
      if (
        !item ||
        !ALLOWED_REPOS.includes(item.repo) ||
        !TICKET.test(item.ticket ?? "") ||
        !/^[a-f0-9]{64}$/.test(item.hash ?? "") ||
        !item.contract ||
        typeof item.contract !== "object"
      )
        throw new Error("invalid batch contract item");
      const entry = {
        repo: item.repo,
        ticket: item.ticket,
        hash: item.hash,
        contract: item.contract,
      };
      if (Array.isArray(item.plannerTests))
        entry.plannerTests = item.plannerTests;
      return entry;
    })
    .sort(compareBatchEntries);
  for (let i = 1; i < sorted.length; i++) {
    if (compareBatchEntries(sorted[i - 1], sorted[i]) === 0)
      throw new Error(`duplicate batch contract: ${sorted[i].repo} ${sorted[i].ticket}`);
  }
  const resolvedScope = validateBatchScope(
    scope ?? {
      kind: "tickets",
      label: sorted
        .map((e) => e.ticket)
        .join(", ")
        .slice(0, 256),
    },
  );
  const chunks = [];
  let current = [];
  for (const item of sorted) {
    const singleFrag = batchFragment({
      kind: "contract-batch",
      scope: resolvedScope,
      exp,
      entries: [item],
    });
    if (singleFrag.length > maxFragmentChars)
      throw new Error(
        `single contract ${item.ticket} exceeds fragment limit (${singleFrag.length} > ${maxFragmentChars})`,
      );
    const singleGrantBytes = estimateSignedBatchBodyBytes(
      [item],
      resolvedScope,
      exp,
    );
    if (singleGrantBytes > maxGrantBodyBytes)
      throw new Error(
        `single contract ${item.ticket} exceeds signed grant body limit (${singleGrantBytes} > ${maxGrantBodyBytes})`,
      );
    const candidate = [...current, item];
    const candidateFrag = batchFragment({
      kind: "contract-batch",
      scope: resolvedScope,
      exp,
      entries: candidate,
    });
    const candidateGrantBytes = estimateSignedBatchBodyBytes(
      candidate,
      resolvedScope,
      exp,
    );
    if (
      current.length > 0 &&
      (candidate.length > maxEntries ||
        candidateFrag.length > maxFragmentChars ||
        candidateGrantBytes > maxGrantBodyBytes)
    ) {
      chunks.push(current);
      current = [item];
    } else {
      current = candidate;
    }
  }
  if (current.length) chunks.push(current);
  const batchCount = chunks.length;
  return chunks.map((entries, batchIndex) => {
    const fragment = batchFragment({
      kind: "contract-batch",
      scope: resolvedScope,
      exp,
      entries,
    });
    return {
      batchIndex,
      batchCount,
      scope: resolvedScope,
      entries,
      url: `https://grant.jamesmiller.blog/?kind=contract&mode=batch${fragment}`,
      fragmentLength: fragment.length,
    };
  });
}
async function fetchAuthority(repo, token, dependencies) {
  try {
    return await (dependencies.authority || contractAuthority)(repo, { token });
  } catch (error) {
    // Honest failure when an authenticated metadata call was refused or failed
    // (401 bad credentials, 403/429 rate limit, any other HTTP status, or a
    // network failure); without a token today's error text stays exactly
    // unchanged.
    if (token && isMetadataFailure(error))
      throw new Error(metadataFailureText(error));
    throw error;
  }
}
async function resolveRepo(repoArg, context) {
  let repo = repoArg;
  if (!repo) {
    const { stdout } = await exec(
      "git",
      ["config", "--get", "remote.origin.url"],
      { cwd: context.cwd, env: scrubEnv(context.env), timeout: 5000 },
    );
    repo =
      /^(?:https:\/\/github\.com\/|git@github\.com:)([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?\s*$/.exec(
        stdout,
      )?.[1];
  }
  if (!ALLOWED_REPOS.includes(repo))
    throw new Error("Select a supported repository with --repo");
  return repo;
}
async function runBatch(rest, context, dependencies) {
  const files = [];
  let repoArg;
  let manifestPath;
  let scopeOpt = null;
  let noOpen = false;
  let allowFallbackFragment = false;
  for (let i = 0; i < rest.length; i++) {
    const flag = rest[i];
    if (flag === "--no-open") {
      noOpen = true;
      continue;
    }
    if (flag === "--allow-fallback-fragment") {
      allowFallbackFragment = true;
      continue;
    }
    const value = rest[++i];
    if (!value)
      return failure("Invalid prework batch options", 2);
    if (flag === "--repo") {
      if (repoArg) return failure("Invalid prework batch options", 2);
      repoArg = value;
    } else if (flag === "--file") {
      files.push(value);
    } else if (flag === "--manifest") {
      if (manifestPath) return failure("Invalid prework batch options", 2);
      manifestPath = value;
    } else if (["--project", "--label", "--feature"].includes(flag)) {
      if (scopeOpt) return failure("Only one of --project, --label, or --feature may be specified", 2);
      scopeOpt = { kind: flag.slice(2), label: value };
    } else {
      return failure("Invalid prework batch options", 2);
    }
  }
  if (!scopeOpt && !manifestPath && !files.length)
    return failure(
      "Usage: sdlc prework --batch [--repo owner/repo] [--file path|-]... [--manifest path|-] [--project name | --label name | --feature name] [--no-open]",
      2,
    );
  try {
    const read = dependencies.readInput || input;
    // Only SDLC_GH_TOKEN (app installation token); fail closed when absent.
    const token = ghTokenFromEnv(context.env);
    if (!token && !dependencies.authority)
      throw new Error(
        "SDLC_GH_TOKEN (app installation token) is required for GitHub metadata reads",
      );
    const authCache = new Map();
    const getAuthority = async (repo) => {
      if (!authCache.has(repo)) {
        authCache.set(repo, await fetchAuthority(repo, token, dependencies));
      }
      return authCache.get(repo);
    };
    const defaultRepo = repoArg
      ? await resolveRepo(repoArg, context)
      : scopeOpt || manifestPath || files.length
        ? await resolveRepo(undefined, context).catch(() => null)
        : null;
    const rawItems = [];
    if (scopeOpt) {
      if (typeof dependencies.resolveScope !== "function")
        throw new Error(
          `--${scopeOpt.kind} requires a scope resolver, which is not available in this CLI build (only explicit --file and --manifest inputs are supported without network/credentials)`,
        );
      const resolved = await dependencies.resolveScope({
        kind: scopeOpt.kind,
        label: scopeOpt.label,
        repo: defaultRepo,
      });
      if (!Array.isArray(resolved) || !resolved.length)
        throw new Error("scope resolved to no tickets");
      for (const entry of resolved) rawItems.push(entry);
    }
    if (manifestPath) {
      const exported = await read(manifestPath);
      let list;
      try {
        list = JSON.parse(exported);
      } catch {
        throw new Error("manifest is invalid JSON");
      }
      if (!Array.isArray(list) || !list.length)
        throw new Error("manifest must be a non-empty JSON array");
      for (const entry of list) rawItems.push(entry);
    }
    for (const filePath of files) {
      const exported = await read(filePath);
      rawItems.push(exported);
    }
    const items = [];
    const seen = new Set();
    for (const raw of rawItems) {
      const { ticket, description } = parseTicketExport(raw);
      const repo =
        raw && typeof raw === "object" && typeof raw.repo === "string"
          ? raw.repo
          : defaultRepo;
      if (!ALLOWED_REPOS.includes(repo))
        throw new Error("Select a supported repository with --repo");
      const key = `${repo}\0${ticket}`;
      if (seen.has(key))
        throw new Error(`duplicate batch contract: ${repo} ${ticket}`);
      seen.add(key);
      const authority = await getAuthority(repo);
      const { contract, hash } = parseContract(ticket, description, authority.locked);
      const item = { repo, ticket, hash, contract };
      if (Array.isArray(contract.plannerTests))
        item.plannerTests = contract.plannerTests;
      items.push(item);
    }
    const scope = scopeOpt
      ? validateBatchScope(scopeOpt)
      : {
          kind: "tickets",
          label: [...items]
            .sort(compareBatchEntries)
            .map((e) => e.ticket)
            .join(", ")
            .slice(0, 256),
        };
    const nowMs = dependencies.now ? dependencies.now() : Date.now();
    const exp = new Date(nowMs + 23 * 3600000).toISOString();
    const builtBatches = buildBatchApprovalUrls(items, { scope, exp });
    const relayUrl = context.env?.SDLC_RELAY_URL;
    const batches = [];
    for (const batch of builtBatches) {
      let url = batch.url;
      if (relayUrl) {
        const shortUrl = await createShortLink({
          mode: "batch",
          payload: JSON.stringify({
            kind: "contract-batch",
            scope: batch.scope,
            exp,
            entries: batch.entries,
          }),
          relayUrl,
          env: context.env,
          fetchFn: dependencies.fetch || globalThis.fetch,
          allowFallbackFragment,
        });
        if (shortUrl) url = shortUrl;
      }
      batches.push({ ...batch, url });
    }
    const approvalUrls = batches.map((b) => b.url);
    if (!context.json) {
      context.stdout?.(
        `Batch scope: ${scope.kind}=${scope.label} (${items.length} contract(s) across ${batches.length} batch URL(s))\n${approvalUrls.map((u, i) => `Batch ${i + 1}/${batches.length}: ${u}`).join("\n")}\n`,
      );
    }
    if (!noOpen) {
      for (const url of approvalUrls) {
        await (dependencies.open || openPage)(url);
      }
    }
    return success({
      mode: "batch",
      scope,
      count: items.length,
      batchCount: batches.length,
      batches,
      approvalUrls,
      status: "approval requested; not yet approved",
    });
  } catch (error) {
    return failure(
      error instanceof Error ? error.message : "prework batch unavailable",
    );
  }
}
export async function run(args, context, dependencies = {}) {
  if (args[0] === "--batch") {
    return runBatch(args.slice(1), context, dependencies);
  }
  const [ticket, ...rest] = args;
  const values = {};
  let allowFallbackFragment = false;
  if (!TICKET.test(ticket ?? ""))
    return failure(
      "Usage: sdlc prework <ticket> [--repo owner/repo] [--file path|-] [--allow-fallback-fragment]",
      2,
    );
  for (let i = 0; i < rest.length; i++) {
    const flag = rest[i];
    if (flag === "--allow-fallback-fragment") {
      allowFallbackFragment = true;
      continue;
    }
    const value = rest[++i];
    if (!["--repo", "--file"].includes(flag) || values[flag] || !value)
      return failure("Invalid prework options", 2);
    values[flag] = value;
  }
  try {
    let repo = values["--repo"];
    if (!repo) {
      const { stdout } = await exec(
        "git",
        ["config", "--get", "remote.origin.url"],
        { cwd: context.cwd, env: scrubEnv(context.env), timeout: 5000 },
      );
      repo =
        /^(?:https:\/\/github\.com\/|git@github\.com:)([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?\s*$/.exec(
          stdout,
        )?.[1];
    }
    if (!ALLOWED_REPOS.includes(repo))
      throw new Error("Select a supported repository with --repo");
    const exported = await (dependencies.readInput || input)(
      values["--file"] || "-",
    );
    let description = exported;
    if (exported.trimStart().startsWith("{")) {
      let value;
      try {
        value = JSON.parse(exported);
      } catch {
        throw new Error("ticket export is invalid JSON");
      }
      if (value?.result?.meta?.partial === true)
        throw new Error("ticket export is partial; fetch the full ticket before prework");
      const issue = value?.result?.issue || value?.issue || value;
      if (issue.identifier !== ticket || typeof issue.description !== "string")
        throw new Error("ticket export identity differs");
      description = issue.description;
    }
    // Only SDLC_GH_TOKEN (app installation token); fail closed when absent.
    const token = ghTokenFromEnv(context.env);
    if (!token && !dependencies.authority)
      throw new Error(
        "SDLC_GH_TOKEN (app installation token) is required for GitHub metadata reads",
      );
    const authority = await fetchAuthority(repo, token, dependencies);
    const { contract, hash } = parseContract(
      ticket,
      description,
      authority.locked,
    );
    const summary = `${ticket}\n${contract.requirements.map((req) => `${req.id}: ${req.claim}\n  Check argv: ${JSON.stringify(req.check)}`).join("\n")}\nAllowed files:\n${contract["allowed-files"].map((glob) => `  ${glob}`).join("\n")}`;
    const payload = {
      repo,
      ticket,
      hash,
      contract,
      exp: new Date(Date.now() + 23 * 3600000).toISOString(),
    };
    const fallbackUrl = `https://grant.jamesmiller.blog/?kind=contract#${Buffer.from(JSON.stringify(payload)).toString("base64url")}`;
    let url = fallbackUrl;
    if (context.env?.SDLC_RELAY_URL) {
      const shortUrl = await createShortLink({
        mode: "single",
        payload: JSON.stringify(payload),
        relayUrl: context.env.SDLC_RELAY_URL,
        env: context.env,
        fetchFn: dependencies.fetch || globalThis.fetch,
        allowFallbackFragment,
      });
      if (shortUrl) url = shortUrl;
    }
    context.stdout?.(
      `Contract SHA-256: ${hash}\n${summary}\nApproval requested: ${url}\n`,
    );
    await (dependencies.open || openPage)(url);
    return success({
      ticket,
      repo,
      hash,
      summary,
      approvalUrl: url,
      status: "approval requested; not yet approved",
    });
  } catch (error) {
    return failure(
      error instanceof Error ? error.message : "prework unavailable",
    );
  }
}
