// Remote metadata only. No PR checkout, shell commands, cache fallback or secret logging.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { ALLOWED_REPOS } from "./grant.js";
import { approvedContract } from "./contract-grant.js";
import { LOCKED, parseContract, preworkMessage } from "./proof-contract.js";
const exec = promisify(execFile);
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
    if (!response.ok || !response.body) throw new Error();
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
  } catch {
    throw new Error("trusted contract metadata unavailable");
  }
}
export function githubContractAPI(token = "", fetcher = fetch) {
  return (path) => {
    if (!path.startsWith("/repos/") || /[\r\n]/.test(path))
      throw new Error("invalid GitHub metadata path");
    return boundedJSON(
      `https://api.github.com${path}`,
      {
        headers: {
          Accept: "application/vnd.github+json",
          "User-Agent": "sdlc-contract",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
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
  { api = githubContractAPI(), base } = {},
) {
  if (!ALLOWED_REPOS.includes(repo))
    throw new Error("unsupported contract repository");
  if (!base) {
    const repository = await api(`/repos/${repo}`);
    if (
      repository.full_name !== repo ||
      typeof repository.default_branch !== "string"
    )
      throw new Error("repository metadata invalid");
    const commit = await api(
      `/repos/${repo}/commits/${encodeURIComponent(repository.default_branch)}`,
    );
    base = commit.sha;
  }
  if (!/^[a-f0-9]{40}$/.test(base ?? ""))
    throw new Error("trusted contract base invalid");
  const config = await baseFile(api, repo, base, "rules/contract-grants.json");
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
    api,
    repo,
    base,
    "rules/grant-credential.json",
  );
  const protectedText = await baseFile(
    api,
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
  const issue = await api(`/repos/${repo}/issues/${config.ledgerIssue}`);
  if (issue?.number !== config.ledgerIssue || issue.pull_request)
    throw new Error("contract ledger is not the designated issue");
  const comments = await pages(
    api,
    `/repos/${repo}/issues/${config.ledgerIssue}/comments`,
  );
  return {
    base,
    config,
    credential,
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
    const { stdout } = await execute(
      cli,
      ["linear", "issue", ticket, "--json"],
      { timeout: 30000, maxBuffer: 2 * 1024 * 1024, env },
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
  { repo, ticket, env = process.env },
  dependencies = {},
) {
  try {
    const description = await (
      dependencies.readLinear || ((id) => readLinearViaOrca(id, { env }))
    )(ticket);
    const authority = await (dependencies.authority || contractAuthority)(repo);
    const parsed = parseContract(ticket, description, authority.locked);
    const approval = approvedContract(
      authority.comments,
      authority.credential,
      { repo, ticket, hash: parsed.hash },
      (dependencies.now || Date.now)(),
    );
    if (!approval) throw new Error();
    return { ...parsed, approval };
  } catch {
    throw new Error(preworkMessage(ticket));
  }
}
