// @ts-check
// Single shared contract-binding module used by BOTH the PR 98 contract gate
// (src/lib/contract-gate.js) and PR 108 trusted CI proof replay.
//
// Simplified design (no sdlc-grant-v3, no preview block, no recheck workflow):
// - Ticket comes from the HEAD COMMIT message: exactly one `Ticket: JAM-n` trailer.
// - Branch name `sdlc/<TICKET>/...` and PR body `Ticket: [JAM-n]` line are hints
//   that must ALL agree with the trailer. Any missing, duplicate, or mismatch fails closed.
// - James's existing head-bound `sdlc-grant-v2` merge grant confirms the ticket and
//   claims he saw for that exact head. Limit: v2 grant does not sign the contract hash.
import { canonical } from "./proof-record.js";
import { TICKET } from "./contract-format.js";
import { parseContract, preworkMessage } from "./proof-contract.js";
import { approvedContract } from "./contract-grant.js";
import {
  contractAuthority,
  githubContractAPI,
  readLinearContract,
} from "./contract-authority.js";
import { APP_LOGIN } from "./attest.js";
import { isAppAuthor } from "./pr-threads.js";

export const NOT_ENROLLED_SUMMARY = "not enrolled";
export const SDLC_BRANCH_PREFIX = "sdlc/";
export const CONTRACT_GATE_ENROLLED_CHECK = "contract-gate-enrolled";
export const CONTRACT_GATE_NOT_ENROLLED_CHECK = "contract-gate-not-enrolled";

/** Single deterministic PR enrolment classifier (opt-in rule for JAM-359).
 * Uses ONLY trusted PR API fields: pr.user (login + type/__typename), pr.head.ref,
 * pr.head.repo.full_name, and pr.base.repo.full_name.
 * Never reads title, body, labels, or commit messages.
 *
 * - Fail-closed fork check: unless both head.repo.full_name and base.repo.full_name
 *   are non-empty strings matching case-insensitively, isFork is true.
 * - A fork PR whose head branch starts with `sdlc/` is NOT same-repo and is treated as
 *   enrolled-and-failing (never a free pass).
 * - An app-authored PR (APP_LOGIN with Bot type when present) is ALWAYS enrolled,
 *   even on a non-sdlc/ branch. Agents cannot opt out.
 * - A same-repo PR whose head branch starts with `sdlc/` is enrolled.
 * - Every other PR (e.g. human, Dependabot, admin-patch PR on non-sdlc/ branch)
 *   is NOT enrolled.
 *
 * @param {any} pr
 * @returns {{enrolled:boolean, reason:'app-author'|'sdlc-branch'|'fork-sdlc-branch'|'not-enrolled', isFork:boolean}} */
export function classifyEnrollment(pr) {
  const headRef = typeof pr?.head?.ref === "string" ? pr.head.ref : "";
  const isSdlcBranch = headRef.startsWith(SDLC_BRANCH_PREFIX);
  const isApp = isAppAuthor(pr?.user, APP_LOGIN);
  const baseRepo =
    typeof pr?.base?.repo?.full_name === "string"
      ? pr.base.repo.full_name
      : "";
  const headRepo =
    typeof pr?.head?.repo?.full_name === "string"
      ? pr.head.repo.full_name
      : "";
  const isFork =
    headRepo === "" ||
    baseRepo === "" ||
    headRepo.toLowerCase() !== baseRepo.toLowerCase();
  if (isSdlcBranch && isFork) {
    return { enrolled: true, reason: "fork-sdlc-branch", isFork: true };
  }
  if (isApp) {
    return { enrolled: true, reason: "app-author", isFork };
  }
  if (isSdlcBranch) {
    return { enrolled: true, reason: "sdlc-branch", isFork: false };
  }
  return { enrolled: false, reason: "not-enrolled", isFork };
}

const SHA40 = /^[a-f0-9]{40}$/;
export const STRICT_ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;

/** Strict canonical millisecond ISO-8601 UTC timestamp check.
 * @param {any} value @returns {boolean} */
export function isStrictIso(value) {
  return (
    typeof value === "string" &&
    STRICT_ISO.test(value) &&
    new Date(value).toISOString() === value
  );
}

export const TICKET_TRAILER_RE =
  /^Ticket:[ \t]*([A-Z][A-Z0-9]*-\d+)[ \t]*\r?$/gm;
export const TICKET_BODY_RE =
  /^Ticket:[ \t]*\[([A-Z][A-Z0-9]*-\d+)\](?:\([^)\r\n]+\))?[ \t]*\r?$/gm;
export const TICKET_BRANCH_RE = /^sdlc\/([A-Z][A-Z0-9]*-\d+)\//;

/** Extract the final paragraph of a commit message (git trailer block).
 * @param {string} commitMessage @returns {string} */
export function commitTrailerBlock(commitMessage) {
  const normalized = commitMessage.replace(/(?:\r?\n)+$/, "");
  const paragraphs = normalized.split(/\r?\n[ \t]*\r?\n/);
  return paragraphs.length >= 2 ? paragraphs[paragraphs.length - 1] : normalized;
}

/** 1. Single fail-closed ticket resolution (no silent fallbacks).
 * Ticket comes from the HEAD commit message (`Ticket: JAM-n` trailer, exact count 1).
 * Branch `sdlc/<TICKET>/...` and PR body `Ticket: [JAM-n]` (exact count 1) must ALL agree.
 * @param {any} pr
 * @param {{headCommitMessage?:string}} options
 * @returns {{ok:true, ticket:string} | {ok:false, reason:string}} */
export function resolveTrustedTicket(pr, options = {}) {
  const commitMessage = options?.headCommitMessage;
  if (typeof commitMessage !== "string" || !commitMessage.trim()) {
    return {
      ok: false,
      reason: "head commit message unavailable for Ticket trailer check",
    };
  }
  const trailerBlock = commitTrailerBlock(commitMessage);
  const trailers = [...trailerBlock.matchAll(TICKET_TRAILER_RE)];
  if (trailers.length !== 1) {
    return {
      ok: false,
      reason:
        trailers.length === 0
          ? "head commit message must contain exactly one Ticket: JAM-n trailer"
          : `head commit message contains ${trailers.length} Ticket trailers; expected exactly one`,
    };
  }
  const trailerTicket = trailers[0][1];

  const body = typeof pr?.body === "string" ? pr.body : "";
  const markers = [...body.matchAll(TICKET_BODY_RE)];
  if (markers.length !== 1) {
    return {
      ok: false,
      reason:
        markers.length === 0
          ? "PR body must contain exactly one Ticket: [JAM-xxx] line"
          : `PR body contains ${markers.length} Ticket: lines; expected exactly one`,
    };
  }
  const bodyTicket = markers[0][1];

  const ref = typeof pr?.head?.ref === "string" ? pr.head.ref : "";
  const branchMatch = TICKET_BRANCH_RE.exec(ref);
  if (!branchMatch) {
    return {
      ok: false,
      reason: `PR head branch '${ref}' must bind ticket via sdlc/<TICKET>/...`,
    };
  }
  const branchTicket = branchMatch[1];

  if (trailerTicket !== bodyTicket || trailerTicket !== branchTicket) {
    return {
      ok: false,
      reason: `ticket mismatch: commit=${trailerTicket}, body=${bodyTicket}, branch=${branchTicket}`,
    };
  }
  return { ok: true, ticket: trailerTicket };
}

/** 2. Trusted base ref check.
 * @param {{baseRef?:string, defaultBranch?:string, baseSha?:string}} input
 * @returns {{ok:true, baseRef:string, baseSha:string} | {ok:false, reason:string}} */
export function verifyTrustedBase({ baseRef, defaultBranch, baseSha }) {
  if (!defaultBranch || typeof defaultBranch !== "string") {
    return { ok: false, reason: "repository default branch unavailable" };
  }
  if (baseRef !== defaultBranch) {
    return {
      ok: false,
      reason: `PR base ref '${baseRef ?? ""}' is not default branch '${defaultBranch}'`,
    };
  }
  if (!SHA40.test(baseSha ?? "")) {
    return { ok: false, reason: "trusted base SHA is not a 40-hex commit SHA" };
  }
  return { ok: true, baseRef, baseSha: /** @type {string} */ (baseSha) };
}

/** 3. Contract reader (Linear + trusted base authority + passkey grant verification).
 * @param {{repo:string, ticket:string, trustedSha:string, baseRef?:string, defaultBranch?:string, linearKey?:string, githubToken?:string, now?:number}} input
 * @param {{readLinear?:(ticket:string, token:string)=>Promise<string>, authority?:(repo:string, opts:{base:string, api?:any})=>Promise<any>, fetcher?:typeof fetch}} [deps] */
export async function loadApprovedContract(input, deps = {}) {
  const {
    repo,
    ticket,
    trustedSha,
    baseRef,
    defaultBranch,
    linearKey = "",
    githubToken = "",
    now = Date.now(),
  } = input ?? {};
  if (!TICKET.test(ticket ?? "")) {
    throw new Error(
      `invalid ticket identifier (${preworkMessage(ticket || "JAM-xxx")})`,
    );
  }
  if (baseRef !== undefined || defaultBranch !== undefined) {
    const baseCheck = verifyTrustedBase({
      baseRef,
      defaultBranch,
      baseSha: trustedSha,
    });
    if (!baseCheck.ok) {
      throw new Error(`${baseCheck.reason} (${preworkMessage(ticket)})`);
    }
  } else if (!SHA40.test(trustedSha ?? "")) {
    throw new Error(`trusted base SHA invalid (${preworkMessage(ticket)})`);
  }

  let description;
  try {
    const reader =
      deps.readLinear ||
      ((id, token) => readLinearContract(id, token, deps.fetcher));
    description = await reader(ticket, linearKey);
  } catch {
    throw new Error(`contract unavailable (${preworkMessage(ticket)})`);
  }

  let authority;
  try {
    const api = githubContractAPI(githubToken, deps.fetcher);
    const loadAuth =
      deps.authority || ((r, opts) => contractAuthority(r, { ...opts, api }));
    authority = await loadAuth(repo, { base: trustedSha, api });
  } catch {
    throw new Error(
      `trusted contract authority unavailable (${preworkMessage(ticket)})`,
    );
  }

  let parsed;
  try {
    parsed = parseContract(ticket, description, authority.locked);
  } catch (error) {
    const reason =
      error instanceof Error ? error.message : "contract block invalid";
    throw new Error(`${reason} (${preworkMessage(ticket)})`);
  }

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
    now,
    { plannerCredential: authority.plannerCredential },
  );
  if (!approval) {
    throw new Error(preworkMessage(ticket));
  }

  return {
    ok: true,
    repo,
    ticket,
    trustedSha,
    hash: parsed.hash,
    canonical: parsed.canonical,
    contract: parsed.contract,
    requirements: parsed.contract.requirements,
    allowedFiles: parsed.contract["allowed-files"],
    approvedAt: approval.approvedAt,
    amended: approval.amended === true,
    approval,
    authority,
  };
}

/** 4. Record-to-contract binding.
 * @param {{repo?:string, ticket:string, hash:string, approvedAt:string, requirements:Array<{id:string, claim:string, check:string[]}>}} contractResult
 * @param {any[]} records
 * @param {{headSha?:string, verifyRecord?:(record:any, expected:any)=>Promise<{ok:boolean,message?:string}>}} [options] */
export async function bindRecordsToContract(
  contractResult,
  records,
  options = {},
) {
  if (
    !contractResult ||
    typeof contractResult !== "object" ||
    !Array.isArray(contractResult.requirements) ||
    !contractResult.requirements.length ||
    contractResult.requirements.some(
      (req) =>
        !req ||
        typeof req.id !== "string" ||
        !Array.isArray(req.check) ||
        !req.check.length,
    )
  ) {
    throw new Error(
      "contractResult.requirements must be a non-empty array of {id, claim, check: string[]}",
    );
  }
  if (!Array.isArray(records)) {
    throw new Error("proof records must be an array");
  }

  const { ticket, hash, approvedAt, requirements, repo } = contractResult;
  const reqIds = new Set(requirements.map((req) => req.id));
  /** @type {Array<{name:string, status:string, message:string}>} */
  const checks = [];
  /** @type {Array<{req:any, record:any}>} */
  const verified = [];
  let failures = 0;

  for (const record of records) {
    const id = record?.requirement?.id;
    if (typeof id !== "string" || !reqIds.has(id)) {
      failures++;
      checks.push({
        name: `proof:${typeof id === "string" && id ? id : "unknown"}`,
        status: "fail",
        message: "extra proof record not declared in approved contract",
      });
    }
  }

  for (const req of requirements) {
    const matches = records.filter(
      (record) => record?.requirement?.id === req.id,
    );
    if (matches.length !== 1) {
      failures++;
      checks.push({
        name: `proof:${req.id}`,
        status: "fail",
        message: matches.length
          ? "duplicate proof records for requirement"
          : "missing proof record",
      });
      continue;
    }
    const record = matches[0];
    if (record?.contract?.ticket !== ticket) {
      failures++;
      checks.push({
        name: `proof:${req.id}`,
        status: "fail",
        message: "proof contract ticket mismatch",
      });
      continue;
    }
    if (
      record?.enrollment?.ticket !== undefined &&
      record.enrollment.ticket !== ticket
    ) {
      failures++;
      checks.push({
        name: `proof:${req.id}`,
        status: "fail",
        message: "proof enrollment ticket mismatch",
      });
      continue;
    }
    if (record?.contract?.hash !== hash) {
      failures++;
      checks.push({
        name: `proof:${req.id}`,
        status: "fail",
        message: "proof contract hash mismatch",
      });
      continue;
    }
    if (
      !isStrictIso(record?.contract?.approvedAt) ||
      record.contract.approvedAt !== approvedAt
    ) {
      failures++;
      checks.push({
        name: `proof:${req.id}`,
        status: "fail",
        message: "proof contract approvedAt mismatch",
      });
      continue;
    }
    if (canonical(record?.command?.argv) !== canonical(req.check)) {
      failures++;
      checks.push({
        name: `proof:${req.id}`,
        status: "fail",
        message: "proof command argv differs from contract check",
      });
      continue;
    }
    if (record?.result?.status !== "PASS") {
      failures++;
      checks.push({
        name: `proof:${req.id}`,
        status: "fail",
        message: "proof result is not PASS",
      });
      continue;
    }
    if (options.verifyRecord) {
      let verdict;
      try {
        verdict = await options.verifyRecord(record, {
          repo,
          head: options.headSha,
          ticket,
          contractHash: hash,
          approvedAt,
          req,
        });
      } catch {
        verdict = {
          ok: false,
          message: "proof signature verification unavailable",
        };
      }
      if (!verdict?.ok) {
        failures++;
        checks.push({
          name: `proof:${req.id}`,
          status: "fail",
          message: verdict?.message || "proof signature invalid",
        });
        continue;
      }
    }
    verified.push({ req, record });
    checks.push({
      name: `proof:${req.id}`,
      status: "pass",
      message: "signed proof matches approved contract hash",
    });
  }

  checks.push({
    name: "proofs-required",
    status: failures ? "fail" : "pass",
    message: failures
      ? `${failures} contract requirement proof(s) missing or invalid`
      : `all ${requirements.length} contract requirement proof(s) verified`,
  });

  return {
    ok: failures === 0,
    requirements,
    verified,
    checks,
  };
}
