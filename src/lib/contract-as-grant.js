// Shared evaluator for opt-in contract-as-grant (JAM-390).
// Imported by bin/grant-valid.mjs, bin/merge-pr.mjs, and src/lib/contract-gate.js.
import { createHash } from "node:crypto";
import {
  LOCKED,
  matchesContractGlob,
  validatePlannerTests,
} from "./contract-format.js";
import { scopeContract } from "./proof-contract.js";
import { classifyEnrollment, resolveTrustedTicket } from "./contract-binding.js";

/**
 * Verify that every signed planner test file exists at head_sha with its exact SHA-256.
 * Fails closed on empty list, invalid schema, missing/unreadable file, or digest mismatch.
 */
export async function verifyPlannerTestsUnchanged(plannerTests, readFileAtHead) {
  if (!Array.isArray(plannerTests) || plannerTests.length === 0) {
    return {
      ok: false,
      code: "planner_tests_missing",
      reason: "Opted-in contract approval is missing signed plannerTests",
    };
  }
  let normalized;
  try {
    normalized = validatePlannerTests(plannerTests);
  } catch (err) {
    return {
      ok: false,
      code: "planner_tests_missing",
      reason:
        err instanceof Error
          ? err.message
          : "Invalid plannerTests schema on contract approval",
    };
  }
  if (typeof readFileAtHead !== "function") {
    return {
      ok: false,
      code: "planner_tests_modified",
      reason: "Planner test reader unavailable",
    };
  }
  for (const entry of normalized) {
    let raw;
    try {
      raw = await readFileAtHead(entry.path);
    } catch {
      return {
        ok: false,
        code: "planner_tests_modified",
        path: entry.path,
        expected: entry.sha256,
        actual: null,
        reason: `Planner test file could not be read at head: ${entry.path}`,
      };
    }
    if (raw === null || raw === undefined) {
      return {
        ok: false,
        code: "planner_tests_modified",
        path: entry.path,
        expected: entry.sha256,
        actual: null,
        reason: `Planner test file missing at head: ${entry.path}`,
      };
    }
    const bytes = Buffer.isBuffer(raw)
      ? raw
      : raw instanceof Uint8Array
        ? Buffer.from(raw)
        : Buffer.from(String(raw), "utf8");
    const actual = createHash("sha256").update(bytes).digest("hex");
    if (actual !== entry.sha256) {
      return {
        ok: false,
        code: "planner_tests_modified",
        path: entry.path,
        expected: entry.sha256,
        actual,
        reason: `Planner test modified at head: ${entry.path}`,
      };
    }
  }
  return { ok: true, checked: normalized.length };
}

/**
 * Check that no changed file (including previous_filename on renames/copies)
 * matches any locked pattern (case-insensitive).
 */
export function checkNoLockedPaths(files, lockedPatterns = LOCKED) {
  const patterns = (Array.isArray(lockedPatterns) ? lockedPatterns : LOCKED)
    .filter((p) => typeof p === "string" && p.length > 0)
    .map((p) => p.toLowerCase());
  const hits = [];
  for (const file of Array.isArray(files) ? files : []) {
    const candidates = [file?.filename, file?.previous_filename].filter(
      (p) => typeof p === "string" && p.length > 0,
    );
    for (const candidate of candidates) {
      const lower = candidate.toLowerCase();
      if (patterns.some((pat) => matchesContractGlob(pat, lower))) {
        hits.push(candidate);
      }
    }
  }
  if (hits.length > 0) {
    return {
      ok: false,
      code: "locked_path_changed",
      paths: hits,
      reason: `Changed file touches locked path(s): ${hits.slice(0, 5).join(", ")}`,
    };
  }
  return { ok: true };
}

/**
 * Evaluate whether an enrolled PR qualifies to use an opted-in contract approval
 * as its merge grant.
 */
export async function evaluateContractAsGrant({
  pr,
  headCommitMessage,
  repo,
  head: _head,
  files,
  filesTruncated = false,
  contract = null,
  approval = null,
  lockedPatterns = LOCKED,
  contractGateResult = null,
  readFileAtHead,
  now = Date.now(),
}) {
  const enrollment = classifyEnrollment(pr);
  if (!enrollment.enrolled) {
    return {
      eligible: false,
      optedIn: false,
      valid: false,
      reason: "not_enrolled",
    };
  }
  if (enrollment.isFork) {
    return {
      eligible: true,
      optedIn: false,
      valid: false,
      state: "invalid",
      code: "fork_refused",
      reason: "Fork PR cannot use contract-as-grant",
    };
  }

  const ticketRes = resolveTrustedTicket(pr, { headCommitMessage });
  if (!ticketRes.ok) {
    return {
      eligible: true,
      optedIn: false,
      valid: false,
      state: "invalid",
      code: "ticket_binding_failed",
      reason: ticketRes.reason,
    };
  }
  const ticket = ticketRes.ticket;

  if (!approval) {
    return {
      eligible: true,
      optedIn: false,
      valid: false,
      state: "pending",
      code: "contract_approval_missing",
      reason: `No signed contract approval found for ${ticket}`,
    };
  }

  if (approval.repo !== repo || approval.ticket !== ticket) {
    return {
      eligible: true,
      optedIn: approval.mergeGrant === true,
      valid: false,
      state: "invalid",
      code: "contract_identity_mismatch",
      reason: `Contract approval targets ${approval.repo} ${approval.ticket}, expected ${repo} ${ticket}`,
    };
  }

  if (approval.mergeGrant !== true) {
    return {
      eligible: false,
      optedIn: false,
      valid: false,
      reason: "contract_not_opted_in",
    };
  }

  const approvedMs = Date.parse(approval.approvedAt);
  const expMs = Date.parse(approval.exp);
  if (
    !Number.isFinite(now) ||
    !Number.isFinite(approvedMs) ||
    !Number.isFinite(expMs) ||
    approvedMs > now ||
    expMs <= now ||
    expMs <= approvedMs
  ) {
    return {
      eligible: true,
      optedIn: true,
      valid: false,
      state: "invalid",
      code: "contract_approval_expired",
      reason: `Contract approval for ${ticket} expired at ${approval.exp}`,
      grantExp: approval.exp,
    };
  }

  if (contract?.hash && approval.hash !== contract.hash) {
    return {
      eligible: true,
      optedIn: true,
      valid: false,
      state: "invalid",
      code: "contract_hash_mismatch",
      reason: `Contract hash mismatch for ${ticket}`,
    };
  }

  if (filesTruncated) {
    return {
      eligible: true,
      optedIn: true,
      valid: false,
      state: "invalid",
      code: "files_truncated",
      reason: "PR changed files list is truncated; failing closed",
    };
  }

  const mergedLocked = [...new Set([...LOCKED, ...(Array.isArray(lockedPatterns) ? lockedPatterns : [])])];
  const lockedRes = checkNoLockedPaths(files, mergedLocked);
  if (!lockedRes.ok) {
    return {
      eligible: true,
      optedIn: true,
      valid: false,
      state: "invalid",
      code: lockedRes.code,
      reason: lockedRes.reason,
    };
  }

  if (contract && Array.isArray(contract["allowed-files"])) {
    const scopeRes = scopeContract(contract, files, {
      verifiedPlannerTests: Array.isArray(approval.plannerTests)
        ? approval.plannerTests.map((t) => t.path)
        : [],
    });
    if (scopeRes.status !== "pass") {
      return {
        eligible: true,
        optedIn: true,
        valid: false,
        state: "invalid",
        code: "scope_exceeded",
        reason: scopeRes.message,
      };
    }
  }

  const ptRes = await verifyPlannerTestsUnchanged(
    approval.plannerTests,
    readFileAtHead,
  );
  if (!ptRes.ok) {
    return {
      eligible: true,
      optedIn: true,
      valid: false,
      state: "invalid",
      code: ptRes.code,
      reason: ptRes.reason,
    };
  }

  if (contractGateResult?.ok !== true) {
    if (contractGateResult?.state === "pending") {
      return {
        eligible: true,
        optedIn: true,
        valid: false,
        state: "pending",
        code: "contract_gate_pending",
        reason:
          contractGateResult.reason ??
          "Waiting for contract-gate-enrolled check run",
      };
    }
    return {
      eligible: true,
      optedIn: true,
      valid: false,
      state: "invalid",
      code: "contract_gate_failed",
      reason:
        contractGateResult?.reason ??
        "contract-gate-enrolled check run did not succeed",
    };
  }

  return {
    eligible: true,
    optedIn: true,
    valid: true,
    state: "valid",
    code: "valid",
    grantType: "contract",
    ticket,
    contractHash: approval.hash,
    grantExp: approval.exp,
    reason: `Contract-as-grant verified for ${ticket} (${approval.hash.slice(0, 8)}), expires ${approval.exp}.`,
  };
}
