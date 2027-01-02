// @ts-check
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { createAttestation, BLOCK as ATTEST_BLOCK } from "../lib/attest.js";
import { loadTagConfig, tagCoderabbit } from "../lib/coderabbit-tag.js";
import { createGitHub, GitHubError, readAppToken, readToken } from "../lib/github.js";
import { ALLOWED_REPOS } from "../lib/grant.js";
import { existingReply, postReply, replyMarker, resolveThread } from "../lib/pr-threads.js";
import { failure, success } from "../lib/json.js";
import {
  checkBody,
  isPlaceholderBody,
  parseSections,
  SECTION_TITLES,
  sectionProblem,
  setSection,
} from "../lib/pr-body.js";
import {
  createScope,
  describeFinding,
  PrivacyError,
  scanHistory,
  scanText,
} from "../lib/privacy.js";
import {
  machineAttachment,
  recordId,
  verifyRecord,
} from "../lib/proof-record.js";
import { loadAnchor } from "../lib/attest.js";
import { renderArtifacts, renderSummaryReport } from "../lib/proof-summary.js";
import { renderIndex, verdictOf } from "../lib/proof-layout.js";
import { localScopeCheck, scopeSummaryLine } from "../lib/proof-scope.js";
import { matchesContractGlob, TICKET } from "../lib/contract-format.js";
import { changedPaths, matchProtected } from "../lib/protected.js";
import {
  TICKET_BRANCH_RE,
  TICKET_TRAILER_RE,
  commitTrailerBlock,
  resolveTrustedTicket,
} from "../lib/contract-binding.js";
import {
  DEFAULT_MAX_RETRIES,
  MAX_RETRIES_CAP,
  runSyncMain,
} from "../lib/pr-sync-main.js";

export const GATE5_EXIT_CODE = 25;

/** Local pre-PR immutability check: fails closed with exit 25 if builder commits
 * touch planner tests, forbidden-files, or protected paths.
 * @param {{planCommitSha:string, headRef?:string, plannerTests?:Array<string|{path:string}>, forbiddenFiles?:string[], protectedPaths?:string[], changedPathsFn?:typeof changedPaths, cwd:string, env:NodeJS.ProcessEnv}} args
 * @returns {Promise<{ok:boolean, exitCode:number, reason:string, touched:string[]}>} */
export async function checkBuilderDiffImmutable({
  planCommitSha,
  headRef = "HEAD",
  plannerTests = [],
  forbiddenFiles = [],
  protectedPaths = [],
  changedPathsFn = changedPaths,
  cwd,
  env,
}) {
  let changed;
  try {
    changed = await changedPathsFn(cwd, env, planCommitSha, headRef);
  } catch (err) {
    return {
      ok: false,
      exitCode: GATE5_EXIT_CODE,
      reason: `unable to inspect builder diff: ${err instanceof Error ? err.message : String(err)}`,
      touched: [],
    };
  }
  if (!Array.isArray(changed)) {
    return {
      ok: false,
      exitCode: GATE5_EXIT_CODE,
      reason: "unable to inspect builder diff: changed paths is not an array",
      touched: [],
    };
  }
  const plannerSet = new Set(
    plannerTests
      .map((item) => (typeof item === "string" ? item : item?.path))
      .filter((p) => typeof p === "string"),
  );
  const plannerHits = changed.filter(
    (p) => plannerSet.has(p) || /^test\/plan-/.test(p),
  );
  if (plannerHits.length) {
    return {
      ok: false,
      exitCode: GATE5_EXIT_CODE,
      reason: `builder diff touches planner test(s): ${plannerHits.join(", ")}`,
      touched: plannerHits,
    };
  }
  const forbiddenHits = changed.filter((p) =>
    forbiddenFiles.some((glob) => matchesContractGlob(glob, p)),
  );
  if (forbiddenHits.length) {
    return {
      ok: false,
      exitCode: GATE5_EXIT_CODE,
      reason: `builder diff touches forbidden file(s): ${forbiddenHits.join(", ")}`,
      touched: forbiddenHits,
    };
  }
  const protectedHits = protectedPaths.length
    ? matchProtected(changed, protectedPaths).map((hit) => hit.file)
    : [];
  if (protectedHits.length) {
    return {
      ok: false,
      exitCode: GATE5_EXIT_CODE,
      reason: `builder diff touches protected path(s): ${protectedHits.join(", ")}`,
      touched: protectedHits,
    };
  }
  return { ok: true, exitCode: 0, reason: "", touched: [] };
}

const exec = promisify(execFile);
const MARKER = "<!-- sdlc:pr v1 -->";
const END = "<!-- /sdlc:pr -->";
/** Canonical branch prefix for commit-trailer ticket resolution (NICE-6).
 * @param {string} ticket */
export function ticketBranchPrefix(ticket) {
  return `sdlc/${ticket}/`;
}
/** Canonical git commit trailer line for ticket resolution (NICE-6).
 * @param {string} ticket */
export function formatTicketTrailer(ticket) {
  return `Ticket: ${ticket}`;
}
/** Validate that a PR branch and commit message follow strict ticket conventions.
 * Matches resolveTrustedTicket: final trailer paragraph only, exact count 1, no duplicates.
 * @param {string} ticket @param {string} branch @param {string} commitMessage */
export function validateTicketConventions(ticket, branch, commitMessage) {
  if (typeof ticket !== "string" || !TICKET.test(ticket)) {
    return { ok: false, reason: "ticket must match JAM-123 format" };
  }
  const prefix = ticketBranchPrefix(ticket);
  const branchMatch =
    typeof branch === "string" ? TICKET_BRANCH_RE.exec(branch) : null;
  if (
    !branchMatch ||
    branchMatch[1] !== ticket ||
    branch.slice(prefix.length).length === 0
  ) {
    return { ok: false, reason: `branch must start with ${prefix}<slug>` };
  }
  if (typeof commitMessage !== "string" || !commitMessage.trim()) {
    return {
      ok: false,
      reason: "commit message unavailable for Ticket trailer check",
    };
  }
  const trailerBlock = commitTrailerBlock(commitMessage);
  const trailers = [...trailerBlock.matchAll(TICKET_TRAILER_RE)];
  if (trailers.length !== 1) {
    return {
      ok: false,
      reason:
        trailers.length === 0
          ? `commit message final paragraph must include '${formatTicketTrailer(ticket)}' trailer`
          : `commit message final paragraph contains ${trailers.length} Ticket: trailers; expected exactly one`,
    };
  }
  if (trailers[0][1] !== ticket) {
    return {
      ok: false,
      reason: `ticket mismatch: commit=${trailers[0][1]}, expected=${ticket}`,
    };
  }
  return { ok: true };
}
/** Ensure the publish branch uses `sdlc/<TICKET>/<slug>`.
 * Fails closed if the branch already names a different ticket.
 * @param {string} ticket @param {string} currentBranch */
function deriveTicketBranch(ticket, currentBranch) {
  const prefix = ticketBranchPrefix(ticket);
  const match = TICKET_BRANCH_RE.exec(currentBranch);
  if (match) {
    if (match[1] !== ticket) {
      throw new UsageError(
        `Branch '${currentBranch}' binds ticket ${match[1]}, which mismatches --ticket ${ticket}`,
      );
    }
    if (currentBranch.slice(prefix.length).length > 0) return currentBranch;
  }
  const tail = currentBranch.split("/").filter(Boolean).pop() ?? "change";
  const slug =
    tail.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "change";
  return `${prefix}${slug}`;
}
/** Ensure HEAD's final trailer paragraph has exactly one `Ticket: <ticket>` line.
 * Amends the commit message only when missing; fails closed on duplicates or mismatches.
 * @param {string} ticket
 * @param {string} commitMessage
 * @param {(args:string[],ctx:import('../cli.js').CommandContext)=>Promise<string>} runGit
 * @param {import('../cli.js').CommandContext} ctx */
async function ensureCommitTicketTrailer(ticket, commitMessage, runGit, ctx) {
  if (typeof commitMessage !== "string" || !commitMessage.trim()) {
    throw new UsageError("HEAD commit message is required");
  }
  const trailerBlock = commitTrailerBlock(commitMessage);
  const trailers = [...trailerBlock.matchAll(TICKET_TRAILER_RE)];
  if (trailers.length > 1) {
    throw new UsageError(
      `HEAD commit message final paragraph contains ${trailers.length} Ticket: trailers; expected exactly one`,
    );
  }
  if (trailers.length === 1) {
    if (trailers[0][1] !== ticket) {
      throw new UsageError(
        `HEAD commit Ticket trailer (${trailers[0][1]}) mismatches --ticket ${ticket}`,
      );
    }
    return commitMessage;
  }
  const amended = `${commitMessage.replace(/(?:\r?\n)+$/, "")}\n\n${formatTicketTrailer(ticket)}`;
  await runGit(["commit", "--amend", "--only", "-m", amended], ctx);
  return await runGit(["log", "-1", "--format=%B"], ctx);
}
class UsageError extends Error {}
class PrivacyRefusal extends Error {
  /** @param {import('../lib/privacy.js').Finding[]} findings */
  constructor(findings) {
    super(
      `privacy gate refused: ${findings.slice(0, 20).map(describeFinding).join("; ")}`,
    );
    this.findings = findings;
  }
}

/**
 * Privacy gate: secrets (gitleaks) and private terms over everything this command
 * would publish: title, body, proof files, and the commits it pushes. Fails closed.
 * Findings carry locations only, never matched text.
 * @param {import('../cli.js').CommandContext} ctx
 * @param {{title?: string, body?: string, proofs?: {name: string, content: Buffer}[], revs?: string[]}} input
 */
export async function privacyScan(ctx, input) {
  const scope = await createScope(ctx, false);
  const findings = [];
  if (input.title !== undefined)
    findings.push(...(await scanText(input.title, "title", scope)));
  if (input.body !== undefined)
    findings.push(...(await scanText(input.body, "body", scope)));
  for (const proof of input.proofs ?? [])
    findings.push(
      ...(await scanText(proof.content, "proof", scope)).map((finding) => ({
        ...finding,
        file: finding.file ?? "proof",
      })),
    );
  if (input.revs)
    findings.push(...(await scanHistory(scope, { revs: input.revs })));
  if (findings.length) throw new PrivacyRefusal(findings);
}

/** @param {string[]} args @param {import('../cli.js').CommandContext} ctx */
async function git(args, ctx) {
  try {
    return (
      await exec("git", args, { cwd: ctx.cwd, env: ctx.env, timeout: 120_000 })
    ).stdout.trim();
  } catch {
    throw new GitHubError("Git command failed; check branch and origin access");
  }
}

/** @param {string[]} args */
function parse(args) {
  const [action, ...rest] = args;
  if (!["open", "shepherd", "attest", "threads", "reply", "resolve", "sync-main"].includes(action))
    throw new UsageError(
      "Usage: sdlc pr threads <number> | sdlc pr reply <number> --thread <threadId|commentId> --body-file <path> | sdlc pr resolve <number> --thread <threadId> | sdlc pr attest <number> | sdlc pr sync-main <number> --contract <path> [--base branch] [--lease expected-head-sha] [--max-retries 0..3] [--dry-run] | sdlc pr open --ticket JAM-123 --reqs REQ-... (--summary text --verification text --risks text | --body-file file) [--proof file ...] [--base branch] [--title text] [--lease expected-head-sha] [--wait] | sdlc pr shepherd <number> [--timeout seconds] [--interval seconds]",
    );
  const options = {
    action,
    number: 0,
    ticket: "",
    reqs: /** @type {string[]} */ ([]),
    proofs: /** @type {string[]} */ ([]),
    base: "",
    title: "",
    summary: "",
    verification: "",
    risks: "",
    bodyFile: "",
    thread: "",
    lease: "",
    contract: "",
    maxRetries: DEFAULT_MAX_RETRIES,
    dryRun: false,
    wait: false,
    timeout: 600,
    interval: 10,
  };
  if (action !== "open") {
    const number = rest.shift();
    if (
      !/^[1-9]\d*$/.test(number ?? "") ||
      !Number.isSafeInteger(Number(number))
    )
      throw new UsageError("PR number must be a positive integer");
    options.number = Number(number);
  }
  const seen = new Set();
  for (let i = 0; i < rest.length; i++) {
    const flag = rest[i];
    if (flag === "--wait" && action === "open" && !seen.has(flag)) {
      options.wait = true;
      seen.add(flag);
      continue;
    }
    if (flag === "--dry-run" && action === "sync-main" && !seen.has(flag)) {
      options.dryRun = true;
      seen.add(flag);
      continue;
    }
    const allowed =
      action === "open"
        ? [
            "--ticket",
            "--reqs",
            "--proof",
            "--base",
            "--title",
            "--summary",
            "--verification",
            "--risks",
            "--body-file",
            "--lease",
            "--timeout",
            "--interval",
          ]
        : action === "sync-main"
          ? ["--contract", "--base", "--lease", "--max-retries"]
          : action === "reply"
            ? ["--thread", "--body-file"]
            : action === "resolve"
              ? ["--thread"]
              : action === "shepherd"
                ? ["--timeout", "--interval"]
                : [];
    if (
      !allowed.includes(flag) ||
      (seen.has(flag) && !["--proof", "--reqs"].includes(flag))
    )
      throw new UsageError("Unknown or repeated PR option");
    seen.add(flag);
    const values = [];
    while (i + 1 < rest.length && !rest[i + 1].startsWith("--"))
      values.push(rest[++i]);
    if (
      !values.length ||
      (!["--reqs", "--proof"].includes(flag) && values.length !== 1)
    )
      throw new UsageError("PR option requires a value");
    const value = values[0];
    if (flag === "--reqs")
      options.reqs.push(...values.flatMap((item) => item.split(",")));
    else if (flag === "--proof") options.proofs.push(...values);
    else if (flag === "--ticket") options.ticket = value;
    else if (flag === "--base") options.base = value;
    else if (flag === "--title") options.title = value;
    else if (flag === "--summary") options.summary = value;
    else if (flag === "--verification") options.verification = value;
    else if (flag === "--risks") options.risks = value;
    else if (flag === "--body-file") options.bodyFile = value;
    else if (flag === "--thread") options.thread = value;
    else if (flag === "--contract") options.contract = value;
    else if (flag === "--max-retries") {
      if (!/^\d+$/.test(value))
        throw new UsageError(`--max-retries must be an integer between 0 and ${MAX_RETRIES_CAP}`);
      const n = Number(value);
      if (!Number.isInteger(n) || n < 0 || n > MAX_RETRIES_CAP)
        throw new UsageError(`--max-retries must be an integer between 0 and ${MAX_RETRIES_CAP}`);
      options.maxRetries = n;
    }
    else if (flag === "--lease") {
      if (!/^[a-f0-9]{40}$/.test(value))
        throw new UsageError(
          "Lease requires the expected 40-character remote head SHA",
        );
      options.lease = value;
    } else {
      if (
        !/^\d+(\.\d+)?$/.test(value) ||
        !Number.isFinite(Number(value)) ||
        Number(value) > 86400 ||
        (flag === "--interval" && Number(value) === 0)
      )
        throw new UsageError(
          "Polling seconds must be bounded non-negative numbers; interval must be positive",
        );
      options[flag === "--timeout" ? "timeout" : "interval"] = Number(value);
    }
  }
  if (
    action === "open" &&
    (!TICKET.test(options.ticket) ||
      !options.reqs.length ||
      options.reqs.some((req) => !/^REQ-[A-Z0-9]+-\d+$/.test(req)))
  )
    throw new UsageError(
      "open requires --ticket JAM-123 and --reqs REQ-AREA-01",
    );
  if (["reply", "resolve"].includes(action)) {
    const valid = action === "resolve"
      ? /^PRRT_[A-Za-z0-9_-]+$/.test(options.thread)
      : /^(?:PRRT_[A-Za-z0-9_-]+|PRRC_[A-Za-z0-9_-]+|[1-9]\d*)$/.test(options.thread);
    if (!valid || options.thread.length > 256 || (action === "reply" && !options.bodyFile))
      throw new UsageError("reply requires --thread threadId|commentId and --body-file; resolve requires --thread threadId");
  }
  if (action === "sync-main" && !options.contract) {
    throw new UsageError("sync-main requires --contract <path>");
  }
  return options;
}

/** @param {any[]} records */
const layoutRecords = (records) =>
  records.length > 0 && records.every((record) => record?.presentation);
/** REQ-PROOF-8 body: one small index row per requirement; layout lives in generated artifacts.
 * @param {string[]} reqs @param {any[]} records */
function renderLayoutIndex(reqs, records) {
  return renderIndex(
    [...new Set(reqs)].map((id) => {
      const matches = records.filter((r) => r?.requirement?.id === id);
      const record = matches.length === 1 ? matches[0] : null;
      return {
        id,
        verdict: record ? verdictOf(record) : "FAIL",
        url: record?.url ?? "",
      };
    }),
  );
}

/** Retain all repository-authored headings/text outside one managed section.
 * Summary, Verification and Risks text, when given, replaces those sections' content.
 * @param {string} template @param {string} ticket @param {string[]} reqs @param {string[]} proofs @param {string} [attestation] container attestation block
 * @param {{summary?: string, verification?: string, risks?: string}} [sections]
 * @param {{records?:any[]}} [artifacts]
 */
export function renderBody(
  template,
  ticket,
  reqs,
  proofs,
  attestation = "",
  sections = {},
  artifacts = {},
) {
  const machineUrls = artifacts.records?.map((record) => record.url) ?? proofs;
  const sectioned = /** @type {const} */ (["summary", "verification", "risks"]).reduce(
    (text, key) =>
      sections[key] ? setSection(text, key, sections[key]) : text,
    template,
  );
  let body = renderManaged(sectioned, ticket, reqs, machineUrls, attestation);
  if (artifacts.records) {
    const supplementary = proofs.filter((url) => !machineUrls.includes(url));
    body = body.replace(
      END,
      `${layoutRecords(artifacts.records) ? renderLayoutIndex(reqs, artifacts.records) : renderArtifacts(reqs, artifacts.records)}\n${supplementary.length ? `Supplementary artifacts:\n${supplementary.map((url) => `- ${url}`).join("\n")}\n\n` : ""}${END}`,
    );
  }
  return body;
}

/** @param {string} template @param {string} ticket @param {string[]} reqs @param {string[]} proofs @param {string} attestation */
function renderManaged(template, ticket, reqs, proofs, attestation) {
  const starts = template.split(MARKER).length - 1;
  const ends = template.split(END).length - 1;
  if (
    starts > 1 ||
    ends > 1 ||
    ends > starts ||
    (ends && template.indexOf(END) < template.indexOf(MARKER))
  )
    throw new UsageError("Malformed or duplicate SDLC template markers");
  const section = `${MARKER}\n### SDLC\n\nTicket: [${ticket}](https://linear.app/issue/${ticket})\n\nREQs: ${[...new Set(reqs)].join(", ")}\n\nProofs:\n${proofs.length ? proofs.map((url) => `- ${url}`).join("\n") : "- None supplied"}\n${attestation ? `\n${attestation}\n` : ""}${END}`;
  if (!starts)
    return `${template}${template.endsWith("\n") ? "\n" : "\n\n"}${section}\n`;
  const start = template.indexOf(MARKER);
  // Adoption templates may have an unclosed marker. Preserve all following
  // headings as human prose outside the newly bounded managed section.
  if (!ends)
    return (
      template.slice(0, start) + section + template.slice(start + MARKER.length)
    );
  return (
    template.slice(0, start) +
    section +
    template.slice(template.indexOf(END) + END.length)
  );
}

/**
 * Real Summary, Verification and Risks text is mandatory, from flags and/or
 * --body-file (its "## Summary" etc. sections; flags win). Same rules as the gate.
 * @param {ReturnType<typeof parse>} options @param {import('../cli.js').CommandContext} ctx
 */
async function resolveSections(options, ctx) {
  /** @type {{summary: string, verification: string, risks: string}} */
  const sections = {
    summary: options.summary,
    verification: options.verification,
    risks: options.risks,
  };
  if (options.bodyFile) {
    let text;
    try {
      text = await readFile(resolve(ctx.cwd, options.bodyFile), "utf8");
    } catch {
      throw new UsageError("Cannot read --body-file");
    }
    const parsed = parseSections(text);
    for (const key of /** @type {const} */ ([
      "summary",
      "verification",
      "risks",
    ]))
      if (!sections[key]) sections[key] = (parsed[key] ?? "").trim();
  }
  const problems = /** @type {const} */ ([
    "summary",
    "verification",
    "risks",
  ]).flatMap((key) => {
    // Compare as the gate will see it: under its own heading.
    const problem = sectionProblem(key, sections[key] || undefined);
    return problem
      ? [
          problem.replace(
            /section is missing; add a "## \w+" heading with real text/,
            `not provided; pass --${key} text or --body-file with a "## ${SECTION_TITLES[key]}" section`,
          ),
        ]
      : [];
  });
  if (problems.length)
    throw new UsageError(
      `open needs real PR body text: ${problems.join("; ")}`,
    );
  return sections;
}

/** Read reply prose before git/token/network work. Reuse existing placeholder rules.
 * @param {string} path @param {import('../cli.js').CommandContext} ctx
 */
async function resolveReplyBody(path, ctx) {
  let body;
  try { body = await readFile(resolve(ctx.cwd, path), "utf8"); }
  catch { throw new UsageError("Cannot read --body-file"); }
  if (isPlaceholderBody(body) || /<!--\s*sdlc:review-reply\b/.test(body) || Buffer.byteLength(body, "utf8") > 60_000)
    throw new UsageError("reply requires a nonempty, non-placeholder body file (at most 60000 UTF-8 bytes)");
  return body;
}

/** Membership comes only from the requested PR's paginated reviewThreads connection.
 * @param {ReturnType<typeof createGitHub>} api
 * @param {{owner:string,name:string,repo:string}} repo
 * @param {ReturnType<typeof parse>} options @param {string} body
 * @param {import('../cli.js').CommandContext} ctx @param {typeof privacyScan} privacy
 */
async function reviewAction(api, repo, options, body, ctx, privacy) {
  const threads = await api.reviewThreads(repo.owner, repo.name, options.number, true);
  if (options.action === "threads") return success({ number: options.number, threads: threads.map(thread => ({
    id: thread.id, path: thread.path, line: thread.line, resolved: thread.isResolved, outdated: thread.isOutdated,
    author: thread.comments.nodes[0]?.author?.login ?? null,
    snippet: (thread.comments.nodes[0]?.body ?? "").replace(/\s+/g, " ").trim().slice(0, 160),
  })) });
  const thread = threads.find(thread => thread.id === options.thread ||
    (options.action === "reply" && thread.comments.nodes.some((/** @type {any} */ comment) =>
      comment.id === options.thread || String(comment.databaseId) === options.thread)));
  if (!thread) throw new UsageError("Review thread does not belong to this PR");
  if (options.action === "resolve") {
    if (!thread.isResolved) await resolveThread(api, thread.id);
    return success({ number: options.number, thread: thread.id, resolved: true });
  }
  const marker = replyMarker(thread.id, body);
  const existing = existingReply(thread.comments.nodes, body, marker);
  if (existing) return success({ number: options.number, thread: thread.id, comment: existing.id, url: existing.url, reused: true });
  const published = `${body}\n\n${marker}`;
  await privacy(ctx, { body: published });
  const comment = await postReply(api, thread.id, published);
  return success({ number: options.number, thread: thread.id, comment: comment.id, url: comment.url, reused: false });
}

const ATTEST_KEY = "/run/sdlc/attest.key";
const ATTEST_CERT = "/run/sdlc/attest.cert";

/**
 * Sign `head` with the container's ephemeral key. Returns '' outside a container (no key or
 * certificate in tmpfs): the gate then fails the PR, which is the intended outcome for host PRs.
 * @param {string} repo @param {string} head @param {(path: string, encoding: 'utf8') => Promise<string>} read
 */
async function attestationBlock(repo, head, read) {
  let keyPem;
  let cert;
  try {
    keyPem = await read(ATTEST_KEY, "utf8");
    cert = JSON.parse(await read(ATTEST_CERT, "utf8"));
  } catch {
    return "";
  }
  try {
    return createAttestation({ keyPem, cert, repo, head });
  } catch {
    throw new GitHubError(
      "Container attestation key or certificate is invalid; recreate the container",
    );
  }
}

/** Replace any attestation blocks in a PR body with `block` (placed inside the managed section when present).
 * @param {string} body @param {string} block */
export function replaceAttestation(body, block) {
  const stripped = body.replace(
    new RegExp(`\\n?${ATTEST_BLOCK.source}\\n?`, "g"),
    "\n",
  );
  if (!block) return stripped;
  const end = stripped.lastIndexOf(END);
  return end === -1
    ? `${stripped.trimEnd()}\n\n${block}\n`
    : `${stripped.slice(0, end).trimEnd()}\n\n${block}\n${stripped.slice(end)}`;
}

/** @param {string} remote */
function repository(remote) {
  const match =
    /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(
      remote,
    );
  if (!match)
    throw new UsageError(
      "origin must be a credential-free github.com repository URL",
    );
  return { owner: match[1], name: match[2], repo: `${match[1]}/${match[2]}` };
}

/** @param {any} value */
function sha(value) {
  if (typeof value !== "string" || !/^[0-9a-f]{40,64}$/.test(value))
    throw new GitHubError("Incomplete GitHub SHA response");
  return value;
}

/** Machine records get an at-a-glance summary-<pr>.md, which the artifact publisher inlines as
 * real Markdown at the top of the report. An explicitly supplied summary-<pr>.md wins.
 * @param {{name:string,content:Buffer,record?:any}[]} proofs @param {string[]} reqs @param {number} number @param {string} [scopeLine] */
export function withSummaryProof(proofs, reqs, number, scopeLine) {
  const name = `summary-${number}.md`;
  const machine = proofs.flatMap((proof) =>
    proof.record
      ? [{ ...proof.record, recordId: recordId(proof.record), record: proof.record }]
      : [],
  );
  if (machine.length && !proofs.some((proof) => proof.name === name))
    proofs.push({
      name,
      content: Buffer.from(renderSummaryReport(reqs, machine, scopeLine)),
    });
  return proofs;
}

/** @param {ReturnType<typeof createGitHub>} api @param {string} repo @param {number} number @param {{name:string, content:Buffer}[]} proofs */
async function uploadProofs(api, repo, number, proofs) {
  if (!proofs.length) return [];
  const root = `/repos/${repo}/git`;
  let parent;
  let tree;
  try {
    const ref = await api.request("GET", `${root}/ref/heads/sdlc-proofs`);
    parent = sha(ref?.object?.sha);
  } catch (error) {
    if (!(error instanceof GitHubError) || error.status !== 404) throw error;
  }
  if (parent)
    tree = sha(
      (await api.request("GET", `${root}/commits/${parent}`))?.tree?.sha,
    );
  const entries = [];
  for (const proof of proofs) {
    const blob = await api.request("POST", `${root}/blobs`, {
      content: proof.content.toString("base64"),
      encoding: "base64",
    });
    entries.push({
      path: `${number}/${proof.name}`,
      mode: "100644",
      type: "blob",
      sha: sha(blob?.sha),
    });
  }
  // Re-running `pr open` replaces this PR's proof set: remove files of an earlier
  // upload that are no longer supplied (e.g. unsupported artifact types), so the
  // artifact publisher never re-reads them. Other PRs' directories stay untouched.
  if (tree) {
    const top = await api.request("GET", `${root}/trees/${tree}`);
    const dir = (top?.tree ?? []).find(
      (/** @type {any} */ entry) =>
        entry?.path === String(number) && entry?.type === "tree",
    );
    if (dir) {
      const stale = await api.request("GET", `${root}/trees/${sha(dir.sha)}`);
      if (stale?.truncated) throw new GitHubError("Proof directory too large");
      const keep = new Set(proofs.map((proof) => proof.name));
      for (const entry of stale?.tree ?? [])
        if (
          entry?.type === "blob" &&
          typeof entry.path === "string" &&
          !keep.has(entry.path)
        )
          entries.push({
            path: `${number}/${entry.path}`,
            mode: "100644",
            type: "blob",
            sha: null,
          });
    }
  }
  const createdTree = await api.request("POST", `${root}/trees`, {
    ...(tree ? { base_tree: tree } : {}),
    tree: entries,
  });
  const commit = await api.request("POST", `${root}/commits`, {
    message: `Proofs for PR #${number}`,
    tree: sha(createdTree?.sha),
    parents: parent ? [parent] : [],
  });
  const commitSha = sha(commit?.sha);
  if (parent)
    await api.request("PATCH", `${root}/refs/heads/sdlc-proofs`, {
      sha: commitSha,
      force: false,
    });
  else
    await api.request("POST", `${root}/refs`, {
      ref: "refs/heads/sdlc-proofs",
      sha: commitSha,
    });
  return proofs.map(
    (proof) =>
      `https://github.com/${repo}/blob/${commitSha}/${number}/${encodeURIComponent(proof.name)}`,
  );
}

/**
 * Latest decisive review per reviewer. COMMENTED and PENDING never change a verdict;
 * APPROVED and DISMISSED clear an earlier CHANGES_REQUESTED. API order is chronological.
 * @param {any[]} reviews @returns {string[]}
 */
function changesRequestedBy(reviews) {
  /** @type {Map<string, string>} */
  const latest = new Map();
  for (const review of reviews) {
    if (typeof review?.state !== "string")
      throw new GitHubError("Incomplete GitHub review response");
    const login = review?.user?.login;
    if (!["APPROVED", "CHANGES_REQUESTED", "DISMISSED"].includes(review.state))
      continue;
    latest.set(typeof login === "string" ? login : "unknown", review.state);
  }
  return [...latest]
    .filter(([, state]) => state === "CHANGES_REQUESTED")
    .map(([login]) => login);
}

/**
 * A thread is outstanding when unresolved, or resolved without any reply: someone other
 * than the opener commented, or the PR author opened it themselves.
 * @param {any[]} threads @param {string} author
 */
function outstandingThreads(threads, author) {
  const out = [];
  for (const thread of threads) {
    const comments = thread.comments.nodes;
    const url = comments[0]?.url ?? "unknown";
    if (!thread.isResolved) {
      out.push({ url, reason: "unresolved" });
      continue;
    }
    const opener = comments[0]?.author?.login;
    const replied = opener === author || comments.length > 1;
    if (!replied) out.push({ url, reason: "no reply" });
  }
  return out;
}

/** @param {ReturnType<typeof createGitHub>} api @param {{owner:string,name:string,repo:string}} repo @param {ReturnType<typeof parse>} options @param {{now:()=>number,sleep:(ms:number)=>Promise<void>}} clock */
async function shepherd(api, repo, options, clock) {
  const deadline = clock.now() + options.timeout * 1000;
  while (true) {
    const pr = await api.request(
      "GET",
      `/repos/${repo.repo}/pulls/${options.number}`,
    );
    const head = sha(pr?.head?.sha);
    if (pr?.state !== "open")
      return failure("PR is not open", 1, { number: options.number });
    const runs = await api.pages(
      `/repos/${repo.repo}/commits/${head}/check-runs?filter=latest`,
      "check_runs",
    );
    const statuses = await api.pages(
      `/repos/${repo.repo}/commits/${head}/statuses`,
    );
    const threads = await api.reviewThreads(
      repo.owner,
      repo.name,
      options.number,
    );
    const reviews = await api.reviews(repo.repo, options.number);
    const checks = runs.map((check) => {
      if (
        typeof check?.name !== "string" ||
        ![
          "queued",
          "in_progress",
          "completed",
          "waiting",
          "requested",
          "pending",
        ].includes(check?.status)
      )
        throw new GitHubError("Incomplete GitHub check response");
      return {
        name: check.name,
        status: check.status,
        conclusion: check.conclusion ?? null,
      };
    });
    const contexts = new Set();
    for (const status of statuses) {
      if (
        typeof status?.context !== "string" ||
        !["pending", "success", "failure", "error"].includes(status?.state)
      )
        throw new GitHubError("Incomplete GitHub status response");
      if (contexts.has(status.context)) continue; // API is newest first.
      contexts.add(status.context);
      checks.push({
        name: status.context,
        status: status.state === "pending" ? "pending" : "completed",
        conclusion: status.state === "pending" ? null : status.state,
      });
    }
    const unresolved = threads.filter((thread) => !thread.isResolved).length;
    const failedChecks = checks
      .filter(
        (check) =>
          check.status === "completed" &&
          !["success", "neutral", "skipped"].includes(check.conclusion),
      )
      .map((check) => check.name);
    const pendingChecks = checks
      .filter((check) => check.status !== "completed")
      .map((check) => check.name);
    const conflict = pr?.mergeable === false || pr?.mergeable_state === "dirty";
    const mergeUnknown = !conflict && pr?.mergeable !== true;
    const author = typeof pr?.user?.login === "string" ? pr.user.login : "";
    const unfinishedThreads = outstandingThreads(threads, author);
    const changesRequested = changesRequestedBy(reviews);
    const data = {
      number: options.number,
      head,
      checks,
      unresolvedThreads: unresolved,
      headChanged: false,
      status: "NOT READY",
      outstanding: {
        failedChecks,
        pendingChecks,
        threads: unfinishedThreads,
        conflict,
        mergeUnknown,
        changesRequested,
      },
    };
    // Recheck head after collecting all APIs; never certify a previous commit.
    const current = await api.request(
      "GET",
      `/repos/${repo.repo}/pulls/${options.number}`,
    );
    if (current?.state !== "open") return failure("PR is not open", 1, data);
    const changed = sha(current?.head?.sha) !== head;
    data.headChanged = changed;
    if (!changed) {
      const problems = [];
      if (failedChecks.length)
        problems.push(`failed checks: ${failedChecks.join(", ")}`);
      if (conflict)
        problems.push(`merge conflict (${pr?.mergeable_state ?? "dirty"})`);
      if (unfinishedThreads.length)
        problems.push(
          `threads needing reply/resolution: ${unfinishedThreads.map((thread) => `${thread.url} (${thread.reason})`).join(", ")}`,
        );
      if (changesRequested.length)
        problems.push(`changes requested by: ${changesRequested.join(", ")}`);
      if (problems.length)
        return failure(`PR not ready: ${problems.join("; ")}`, 1, data);
      if (checks.length && !pendingChecks.length && !mergeUnknown) {
        data.status = "READY";
        return success(data);
      }
    }
    if (clock.now() >= deadline)
      return failure(
        `PR pending at timeout${pendingChecks.length ? `: checks ${pendingChecks.join(", ")}` : ""}${mergeUnknown ? ": mergeability unknown" : ""}`,
        3,
        data,
      );
    await clock.sleep(
      Math.min(options.interval * 1000, Math.max(0, deadline - clock.now())),
    );
  }
}

/**
 * Test seams keep GitHub fully stubbed and clocks deterministic.
 * @param {string[]} args
 * @param {import('../cli.js').CommandContext} ctx
 * @param {{privacy?:typeof privacyScan, fetchImpl?:typeof fetch, readTokenFile?:(path:string,encoding:'utf8')=>Promise<string>, readAttestFile?:(path:string,encoding:'utf8')=>Promise<string>, git?:(args:string[],ctx:import('../cli.js').CommandContext)=>Promise<string>, now?:()=>number, sleep?:(ms:number)=>Promise<void>, planRecord?:any, contract?:any, protectedPaths?:string[], changedPathsFn?:typeof changedPaths}} [dependencies]
 * @returns {Promise<import('../lib/json.js').CommandResult>}
 */
export async function run(args, ctx, dependencies = {}) {
  let opened = null;
  let waitTag = "";
  try {
    const options = parse(args);
    // Refuse empty body text before any git, token or network work.
    const sections =
      options.action === "open" ? await resolveSections(options, ctx) : {};
    const isReviewAction = ["threads", "reply", "resolve"].includes(options.action);
    const isAppOnlyAction = isReviewAction || options.action === "sync-main";
    const replyBody = options.action === "reply" ? await resolveReplyBody(options.bodyFile, ctx) : "";
    const runGit = dependencies.git ?? git;
    const repo = repository(await runGit(["remote", "get-url", "origin"], ctx));
    if (isReviewAction && !ALLOWED_REPOS.includes(repo.repo))
      throw new UsageError("Review thread commands are limited to JamesMillerBlog/agent-tools and JamesMillerBlog/blog");
    const api = createGitHub({
      token: isAppOnlyAction ? await readAppToken(dependencies.readTokenFile) : await readToken(ctx.env, dependencies.readTokenFile),
      fetchImpl: dependencies.fetchImpl,
    });
    if (isReviewAction) return await reviewAction(api, repo, options, replyBody, ctx, dependencies.privacy ?? privacyScan);
    const readAttest = dependencies.readAttestFile ?? readFile;
    if (options.action === "sync-main") {
      return await runSyncMain({
        api,
        repo,
        options,
        ctx,
        runGit,
        readAttest,
        privacy: dependencies.privacy ?? privacyScan,
        renderBody,
        uploadProofs,
        validateTicketConventions,
        attestationBlock,
        buildAttestation: dependencies.buildAttestation,
        runProof: dependencies.runProof,
        now: dependencies.now,
      });
    }
    if (options.action === "attest") {
      // Sign only a head this container itself holds and that is the PR's current head.
      const pr = await api.request(
        "GET",
        `/repos/${repo.repo}/pulls/${options.number}`,
      );
      const local = await runGit(["rev-parse", "HEAD"], ctx);
      if (pr?.state !== "open" || typeof pr?.body !== "string")
        throw new UsageError("PR is not open");
      if (sha(pr?.head?.sha) !== local)
        throw new UsageError(
          "Local HEAD is not the PR head; push this container's HEAD first (sdlc pr open) before attesting",
        );
      const block = await attestationBlock(repo.repo, local, readAttest);
      if (!block)
        throw new UsageError(
          "No container attestation key or certificate; run inside an sdlc recipe container",
        );
      const updated = replaceAttestation(pr.body, block);
      if (updated !== pr.body) {
        await (dependencies.privacy ?? privacyScan)(ctx, { body: updated });
        await api.request(
          "PATCH",
          `/repos/${repo.repo}/pulls/${options.number}`,
          { body: updated },
        );
      }
      return success({ number: options.number, head: local, attested: true });
    }
    if (options.action === "open") {
      let branch = await runGit(
        ["symbolic-ref", "--quiet", "--short", "HEAD"],
        ctx,
      );
      if (!branch || ["main", "master", "sdlc-proofs"].includes(branch))
        throw new UsageError(
          "Open PRs from a non-default feature branch, not detached HEAD",
        );
      const metadata = await api.request("GET", `/repos/${repo.repo}`);
      const base = options.base || metadata?.default_branch;
      if (
        typeof base !== "string" ||
        !base ||
        base === branch ||
        branch === metadata?.default_branch
      )
        throw new UsageError("PR needs distinct feature and base branches");
      const targetBranch = deriveTicketBranch(options.ticket, branch);
      if (targetBranch === base)
        throw new UsageError("PR needs distinct feature and base branches");
      const title =
        options.title || (await runGit(["log", "-1", "--format=%s"], ctx));
      if (!title.trim()) throw new UsageError("PR title is required");
      let template;
      try {
        template = await readFile(
          resolve(ctx.cwd, ".github/pull_request_template.md"),
          "utf8",
        );
      } catch {
        throw new UsageError(
          "Repository .github/pull_request_template.md is required",
        );
      }
      let commitMessage = await runGit(["log", "-1", "--format=%B"], ctx);
      commitMessage = await ensureCommitTicketTrailer(
        options.ticket,
        commitMessage,
        runGit,
        ctx,
      );
      if (targetBranch !== branch) {
        await runGit(["branch", "-m", branch, targetBranch], ctx);
        branch = targetBranch;
      }
      const conventionCheck = validateTicketConventions(
        options.ticket,
        branch,
        commitMessage,
      );
      if (!conventionCheck.ok)
        throw new UsageError(conventionCheck.reason ?? "Ticket convention check failed");
      const headSha = await runGit(["rev-parse", "HEAD"], ctx);
      const attestation = await attestationBlock(
        repo.repo,
        headSha,
        readAttest,
      );
      const body = renderBody(
        template,
        options.ticket,
        options.reqs,
        [],
        attestation,
        sections,
      );
      const initialTicketCheck = resolveTrustedTicket(
        { body, head: { ref: branch } },
        { headCommitMessage: commitMessage },
      );
      if (!initialTicketCheck.ok)
        throw new UsageError(initialTicketCheck.reason);
      const proofs = [];
      const names = new Set();
      for (const path of options.proofs) {
        const name = basename(path);
        if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(name) || names.has(name))
          throw new UsageError(
            "Proof filenames must be unique, safe basenames",
          );
        names.add(name);
        const content = await readFile(resolve(ctx.cwd, path));
        if (!content.length || content.length > 20 * 1024 * 1024)
          throw new UsageError("Proof files must contain 1 byte to 20 MiB");
        // Arbitrary legacy attachments stay supplementary. Canonical machine records
        // must verify before publication, and are rendered as independently identified rows.
        let record;
        if (name.endsWith(".json")) {
          try {
            record = machineAttachment(content);
          } catch {
            throw new UsageError(
              "Machine proof attachment must be canonical JSON",
            );
          }
          if (record) {
            const verdict = verifyRecord(record, {
              anchor: await loadAnchor(),
              at: (dependencies.now ?? Date.now)(),
              repo: repo.repo,
              head: headSha,
            });
            if (!verdict.ok)
              throw new UsageError(
                "Machine proof signature or identity invalid",
              );
          }
        }
        proofs.push({ name, content, ...(record ? { record } : {}) });
      }
      // Refuse before anything leaves this machine: push, title, body, proofs.
      const gate = dependencies.privacy ?? privacyScan;
      let revs = ["HEAD"];
      try {
        await runGit(
          ["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${base}`],
          ctx,
        );
        revs = [`origin/${base}..HEAD`];
      } catch {
        /* unknown base: scan all of HEAD */
      }
      await gate(ctx, { title, body, proofs, revs });
      const planRecord = dependencies.planRecord;
      const contract = dependencies.contract;
      const immutPlannerTests =
        planRecord?.plannerTests ?? contract?.plannerTests ?? [];
      const immutForbiddenFiles = contract?.["forbidden-files"] ?? [];
      if (immutPlannerTests.length || immutForbiddenFiles.length) {
        const planBase =
          planRecord?.planCommitSha ||
          (await runGit(["rev-parse", `origin/${base}`], ctx));
        const immutable = await checkBuilderDiffImmutable({
          planCommitSha: planBase,
          headRef: "HEAD",
          plannerTests: immutPlannerTests,
          forbiddenFiles: immutForbiddenFiles,
          protectedPaths: dependencies.protectedPaths ?? [],
          changedPathsFn: dependencies.changedPathsFn ?? changedPaths,
          cwd: ctx.cwd,
          env: ctx.env,
        });
        if (!immutable.ok)
          return failure(immutable.reason, GATE5_EXIT_CODE, opened);
      }
      const existing = await api.pages(
        `/repos/${repo.repo}/pulls?state=open&head=${encodeURIComponent(`${repo.owner}:${branch}`)}&base=${encodeURIComponent(base)}`,
      );
      if (existing.length > 1)
        throw new GitHubError("Multiple matching pull requests");
      // Lease is opt-in and scoped to this existing PR branch only: never main,
      // another ref, or a moving remote head. Git enforces the same check atomically.
      if (
        options.lease &&
        (existing.length !== 1 || existing[0].head?.sha !== options.lease)
      ) {
        throw new UsageError(
          "Lease does not match the existing PR branch head",
        );
      }
      const lease = options.lease
        ? [`--force-with-lease=refs/heads/${branch}:${options.lease}`]
        : [];
      await runGit(
        ["push", ...lease, "--", "origin", `HEAD:refs/heads/${branch}`],
        ctx,
      );
      let pr = existing[0];
      if (!pr) {
        try {
          pr = await api.request("POST", `/repos/${repo.repo}/pulls`, {
            title,
            head: branch,
            base,
            body,
          });
        } catch (error) {
          if (!(error instanceof GitHubError) || error.status !== 422)
            throw error;
          const raced = await api.pages(
            `/repos/${repo.repo}/pulls?state=open&head=${encodeURIComponent(`${repo.owner}:${branch}`)}&base=${encodeURIComponent(base)}`,
          );
          if (raced.length !== 1) throw error;
          pr = raced[0];
          existing.push(pr);
        }
      }
      if (!Number.isSafeInteger(pr?.number) || pr.number <= 0)
        throw new GitHubError("Incomplete GitHub pull request response");
      opened = {
        number: pr.number,
        url: `https://github.com/${repo.repo}/pull/${pr.number}`,
      };
      // Existing PR prose is authoritative; replace only its managed section.
      const source = existing.length ? pr.body : template;
      if (typeof source !== "string")
        throw new GitHubError("Incomplete GitHub pull request body");
      // Layout records are rendered per requirement by the publisher; no hand-built summary.
      if (!proofs.some((proof) => proof.record?.presentation)) {
        let scopeLine;
        try {
          // Evidence only: the gate recomputes scope from the trusted PR base, never from here.
          const baseSha = await runGit(["rev-parse", `origin/${base}`], ctx);
          scopeLine = scopeSummaryLine(
            await localScopeCheck(ctx, options.ticket, baseSha.trim(), headSha.trim()),
          );
        } catch {
          scopeLine = scopeSummaryLine(null);
        }
        withSummaryProof(proofs, options.reqs, pr.number, scopeLine);
      }
      const links = await uploadProofs(api, repo.repo, pr.number, proofs);
      const records = proofs.flatMap((proof, index) =>
        proof.record
          ? [{ ...proof.record, url: links[index], signatureVerified: true }]
          : [],
      );
      const filled = renderBody(
        source,
        options.ticket,
        options.reqs,
        links,
        attestation,
        sections,
        records.length ? { records } : {},
      );
      const verdict = checkBody(filled);
      if (!verdict.ok)
        throw new UsageError(
          `PR body would fail the gate: ${verdict.problems.join("; ")}`,
        );
      const finalTicketCheck = resolveTrustedTicket(
        { body: filled, head: { ref: branch } },
        { headCommitMessage: commitMessage },
      );
      if (!finalTicketCheck.ok)
        throw new UsageError(finalTicketCheck.reason);
      if (filled !== pr.body) await gate(ctx, { body: filled });
      if (filled !== pr.body)
        await api.request("PATCH", `/repos/${repo.repo}/pulls/${pr.number}`, {
          body: filled,
        });
      // JAM-362: bot-authored PRs are skipped by CodeRabbit until tagged. Idempotent, best effort.
      let tag = { status: "skipped" };
      try {
        tag = await tagCoderabbit({
          api,
          repo: repo.repo,
          number: pr.number,
          config: dependencies.coderabbitConfig ?? (await loadTagConfig()),
          post: dependencies.postComment,
        });
      } catch {
        tag = { status: "failed" };
      }
      if (!options.wait)
        return success({
          ...opened,
          proofs: links,
          attested: Boolean(attestation),
          ...(tag.status === "skipped" ? {} : { coderabbit: tag.status }),
        });
      if (tag.status !== "skipped") waitTag = tag.status;
      options.number = pr.number;
    }
    const settled = await shepherd(api, repo, options, {
      now: dependencies.now ?? Date.now,
      sleep:
        dependencies.sleep ??
        ((ms) => new Promise((resolve) => setTimeout(resolve, ms))),
    });
    // `open --wait` keeps the tagging status in every outcome; standalone shepherd is unchanged.
    return options.action === "open" && waitTag
      ? { ...settled, data: { ...(settled.data ?? {}), coderabbit: waitTag } }
      : settled;
  } catch (error) {
    if (error instanceof PrivacyRefusal)
      return failure(error.message, 1, {
        ...(opened ?? {}),
        findings: error.findings,
      });
    if (error instanceof PrivacyError) return failure(error.message, 1, opened);
    return failure(
      error instanceof UsageError || error instanceof GitHubError
        ? error.message
        : "PR command failed",
      error instanceof UsageError ? 2 : 1,
      opened,
    );
  }
}
