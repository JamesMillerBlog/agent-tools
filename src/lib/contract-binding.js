// @ts-check
// Single shared contract-binding module used by BOTH the PR 98 contract gate
// (src/lib/contract-gate.js) and PR 108 trusted CI proof replay.
//
// No other module may duplicate ticket binding, trusted-base verification,
// Linear contract loading, or proof-record-to-contract binding logic.
import { canonical } from "./proof-record.js";
import { parseContract, preworkMessage, TICKET } from "./proof-contract.js";
import { approvedContract } from "./contract-grant.js";
import {
  contractAuthority,
  githubContractAPI,
  readLinearContract,
} from "./contract-authority.js";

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

/** 1. Trusted ticket binding.
 * Requires EXACTLY ONE `Ticket: [JAM-xxx]` line in the PR body (title ignored)
 * bound to the PR head branch convention `sdlc/<TICKET>/...`.
 * @param {any} pr
 * @returns {{ok:true, ticket:string} | {ok:false, reason:string}} */
export function resolveTrustedTicket(pr) {
  const body = typeof pr?.body === "string" ? pr.body : "";
  const markers = [...body.matchAll(/^Ticket:\s*\[([A-Z][A-Z0-9]*-\d+)\]/gm)];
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
  const branchMatch = /^sdlc\/([A-Z][A-Z0-9]*-\d+)\//.exec(ref);
  if (!branchMatch) {
    return {
      ok: false,
      reason: `PR head branch '${ref}' must bind ticket via sdlc/<TICKET>/...`,
    };
  }
  if (branchMatch[1] !== bodyTicket) {
    return {
      ok: false,
      reason: `PR body ticket ${bodyTicket} does not match branch ticket ${branchMatch[1]}`,
    };
  }
  return { ok: true, ticket: bodyTicket };
}

/** 2. Trusted base ref check.
 * Trust root files (rules/contract-grants.json, rules/grant-credential.json,
 * .sdlc/protected-paths) MUST be read at the immutable 40-hex commit SHA of the
 * repository default branch, never from a PR head or mutable branch ref.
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
 * Network edges are injectable for tests; contract parsing and grant verification
 * always execute the real implementation.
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
    throw new Error(`invalid ticket identifier (${preworkMessage(ticket || "JAM-xxx")})`);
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
    // readLinearContract expects a string token (never an options object).
    description = await reader(ticket, linearKey);
  } catch {
    throw new Error(`contract unavailable (${preworkMessage(ticket)})`);
  }

  let authority;
  try {
    const api = githubContractAPI(githubToken, deps.fetcher);
    const loadAuth =
      deps.authority || ((r, opts) => contractAuthority(r, { api, ...opts }));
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
    { repo, ticket, hash: parsed.hash },
    now,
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
    approval,
    authority,
  };
}

/** 4. Record-to-contract binding.
 * Enforces exact 1:1 mapping from contract requirements (canonical argv array check)
 * to proof records. Rejects missing, duplicate, extra, mismatched ticket/hash/approvedAt,
 * or non-matching command argv.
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

  // Reject unknown/extra requirement IDs not declared in the approved contract.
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
