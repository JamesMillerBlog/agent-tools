// Opt-in contract-as-grant evaluation and machine-readable contract-gate output binding.
import { createHash } from 'node:crypto';
import {
  LOCKED,
  TICKET,
  canonicalContract,
  contractJSON,
  matchesContractGlob,
  validateContractGlob,
} from './contract-format.js';
import { MAX_GRANT_LIFETIME_MS } from './grant.js';
import { resolveTrustedTicket } from './contract-binding.js';
import { scopeContract } from './proof-contract.js';

export const CONTRACT_GATE_OUTPUT_TITLE = 'sdlc-contract-gate-output-v1';

const SHA40_RE = /^[a-f0-9]{40}$/;
const SHA64_RE = /^[a-f0-9]{64}$/;
const OUTPUT_KEYS = ['allowedFiles', 'hash', 'head', 'repo', 'ticket', 'v'];
const IS_CANONICAL_ISO = (value) =>
  typeof value === 'string' &&
  /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) &&
  new Date(value).toISOString() === value;

export function formatContractGateAnnotation({ repo, ticket, head, hash, allowedFiles }) {
  if (typeof repo !== 'string' || !repo.trim()) {
    throw new Error('invalid repo for contract gate annotation');
  }
  if (!TICKET.test(ticket ?? '')) {
    throw new Error('invalid ticket for contract gate annotation');
  }
  if (!SHA40_RE.test(head ?? '')) {
    throw new Error('invalid head SHA for contract gate annotation');
  }
  if (!SHA64_RE.test(hash ?? '')) {
    throw new Error('invalid contract hash for contract gate annotation');
  }
  if (!Array.isArray(allowedFiles) || allowedFiles.length === 0) {
    throw new Error('allowedFiles must be a non-empty array');
  }
  const validated = allowedFiles.map((glob) => validateContractGlob(glob, LOCKED));
  const payload = canonicalContract({
    v: 1,
    repo,
    ticket,
    head,
    hash,
    allowedFiles: validated,
  });
  return `::notice title=${CONTRACT_GATE_OUTPUT_TITLE}::${payload}`;
}

export function parseContractGateAnnotations(annotations, expected = {}) {
  if (!Array.isArray(annotations)) {
    return { ok: false, code: 'contract_gate_output_missing', reason: 'contract-gate-enrolled annotations unavailable' };
  }
  const matches = annotations.filter(
    (ann) =>
      ann &&
      ann.annotation_level === 'notice' &&
      ann.title === CONTRACT_GATE_OUTPUT_TITLE &&
      typeof ann.message === 'string',
  );
  if (matches.length === 0) {
    return {
      ok: false,
      code: 'contract_gate_output_missing',
      reason: `missing ${CONTRACT_GATE_OUTPUT_TITLE} notice annotation on contract-gate-enrolled check run`,
    };
  }
  if (matches.length > 1) {
    return {
      ok: false,
      code: 'contract_gate_output_invalid',
      reason: `expected exactly one ${CONTRACT_GATE_OUTPUT_TITLE} annotation, found ${matches.length}`,
    };
  }
  let parsed;
  try {
    parsed = contractJSON(matches[0].message);
  } catch {
    return {
      ok: false,
      code: 'contract_gate_output_invalid',
      reason: `malformed JSON in ${CONTRACT_GATE_OUTPUT_TITLE} annotation`,
    };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, code: 'contract_gate_output_invalid', reason: 'annotation payload is not an object' };
  }
  const keys = Object.keys(parsed).sort();
  if (keys.join(',') !== OUTPUT_KEYS.join(',')) {
    return { ok: false, code: 'contract_gate_output_invalid', reason: 'annotation payload has unexpected keys' };
  }
  if (parsed.v !== 1) {
    return { ok: false, code: 'contract_gate_output_invalid', reason: `unsupported annotation version: ${String(parsed.v)}` };
  }
  if (typeof parsed.repo !== 'string' || !parsed.repo.trim()) {
    return { ok: false, code: 'contract_gate_output_invalid', reason: 'annotation repo invalid' };
  }
  if (!TICKET.test(parsed.ticket ?? '')) {
    return { ok: false, code: 'contract_gate_output_invalid', reason: 'annotation ticket invalid' };
  }
  if (!SHA40_RE.test(parsed.head ?? '')) {
    return { ok: false, code: 'contract_gate_output_invalid', reason: 'annotation head SHA invalid' };
  }
  if (!SHA64_RE.test(parsed.hash ?? '')) {
    return { ok: false, code: 'contract_gate_output_invalid', reason: 'annotation contract hash invalid' };
  }
  if (!Array.isArray(parsed.allowedFiles) || parsed.allowedFiles.length === 0) {
    return { ok: false, code: 'contract_gate_output_invalid', reason: 'annotation allowedFiles must be non-empty' };
  }
  let allowedFiles;
  try {
    allowedFiles = parsed.allowedFiles.map((glob) => validateContractGlob(glob, LOCKED));
  } catch (err) {
    return {
      ok: false,
      code: 'contract_gate_output_invalid',
      reason: `annotation allowedFiles invalid: ${err instanceof Error ? err.message : 'invalid glob'}`,
    };
  }
  if (expected.repo !== undefined && parsed.repo !== expected.repo) {
    return { ok: false, code: 'contract_gate_output_invalid', reason: 'annotation repo mismatch' };
  }
  if (expected.ticket !== undefined && parsed.ticket !== expected.ticket) {
    return { ok: false, code: 'contract_gate_output_invalid', reason: 'annotation ticket mismatch' };
  }
  if (expected.head !== undefined && parsed.head !== expected.head) {
    return { ok: false, code: 'contract_gate_output_invalid', reason: 'annotation head SHA mismatch' };
  }
  return {
    ok: true,
    repo: parsed.repo,
    ticket: parsed.ticket,
    head: parsed.head,
    hash: parsed.hash,
    allowedFiles,
    contract: {
      hash: parsed.hash,
      'allowed-files': allowedFiles,
    },
  };
}

export async function verifyPlannerTestsUnchanged(plannerTests, readFileAtHead) {
  if (!Array.isArray(plannerTests) || plannerTests.length === 0) {
    return {
      ok: false,
      code: 'planner_tests_missing',
      reason: 'opted-in contract-as-grant approval has no signed plannerTests',
    };
  }
  if (typeof readFileAtHead !== 'function') {
    return {
      ok: false,
      code: 'planner_tests_modified',
      reason: 'head file reader unavailable for plannerTests verification',
    };
  }
  const verifiedPlannerTests = [];
  for (const entry of plannerTests) {
    if (!entry || typeof entry.path !== 'string' || !SHA64_RE.test(entry.sha256 ?? '')) {
      return {
        ok: false,
        code: 'planner_tests_modified',
        reason: 'invalid plannerTests entry in approval',
      };
    }
    let bytes;
    try {
      bytes = await readFileAtHead(entry.path);
    } catch {
      return {
        ok: false,
        code: 'planner_tests_modified',
        reason: `planner test ${entry.path} could not be read at head`,
      };
    }
    if (bytes === null || bytes === undefined) {
      return {
        ok: false,
        code: 'planner_tests_modified',
        reason: `planner test ${entry.path} is missing at head`,
      };
    }
    const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(String(bytes), 'utf8');
    const actual = createHash('sha256').update(buf).digest('hex');
    if (actual !== entry.sha256) {
      return {
        ok: false,
        code: 'planner_tests_modified',
        reason: `planner test ${entry.path} digest mismatch at head`,
      };
    }
    verifiedPlannerTests.push(entry.path);
  }
  return { ok: true, verifiedPlannerTests };
}

export function checkNoLockedPaths(files, lockedPatterns = LOCKED) {
  if (!Array.isArray(files)) {
    return { ok: false, code: 'locked_path_changed', reason: 'PR changed files unavailable' };
  }
  for (const file of files) {
    const paths = [file?.filename, ...(file?.previous_filename ? [file.previous_filename] : [])];
    for (const p of paths) {
      if (typeof p !== 'string' || !p) continue;
      for (const pattern of lockedPatterns) {
        if (matchesContractGlob(pattern, p)) {
          return {
            ok: false,
            code: 'locked_path_changed',
            reason: `changed file ${p} matches locked pattern ${pattern}`,
          };
        }
      }
    }
  }
  return { ok: true };
}

export async function evaluateContractAsGrant({
  pr,
  headCommitMessage,
  repo,
  head,
  files,
  filesTruncated = false,
  contract,
  approval,
  lockedPatterns = LOCKED,
  contractGateResult,
  readFileAtHead,
  now = Date.now(),
}) {
  if (!contractGateResult?.ok) {
    return {
      valid: false,
      state: 'invalid',
      code: 'contract_gate_failed',
      reason: contractGateResult?.reason || 'contract-gate-enrolled check did not pass',
    };
  }
  if (!pr || pr.state !== 'open' || pr.base?.ref !== 'main') {
    return { valid: false, state: 'invalid', code: 'pr_state', reason: 'Open PR targeting main required' };
  }
  if (!SHA40_RE.test(head ?? '')) {
    return { valid: false, state: 'invalid', code: 'malformed', reason: 'Invalid PR head SHA' };
  }
  const ticketRes = resolveTrustedTicket(pr, { headCommitMessage });
  if (!ticketRes.ok) {
    return { valid: false, state: 'invalid', code: 'ticket_invalid', reason: ticketRes.reason };
  }
  const ticket = ticketRes.ticket;

  if (!approval || approval.mergeGrant !== true) {
    return {
      valid: false,
      state: 'pending',
      code: 'merge_grant_not_opted_in',
      reason: `Contract approval for ${ticket} did not opt into mergeGrant`,
    };
  }
  if (approval.repo !== repo || approval.ticket !== ticket) {
    return {
      valid: false,
      state: 'invalid',
      code: 'contract_identity_mismatch',
      reason: `Contract approval targets ${approval.repo} ${approval.ticket}, expected ${repo} ${ticket}`,
    };
  }
  if (!Number.isFinite(now) || !IS_CANONICAL_ISO(approval.approvedAt) || !IS_CANONICAL_ISO(approval.exp)) {
    return { valid: false, state: 'invalid', code: 'expired', reason: 'Contract merge grant timestamp invalid' };
  }
  const approvedMs = Date.parse(approval.approvedAt);
  const expMs = Date.parse(approval.exp);
  if (approvedMs > now || expMs <= now || expMs <= approvedMs || expMs - approvedMs > MAX_GRANT_LIFETIME_MS) {
    return {
      valid: false,
      state: 'invalid',
      code: 'expired',
      reason: `Contract merge grant expired at ${approval.exp}. Approve again on the grant page.`,
      grantExp: approval.exp,
    };
  }

  // Fail closed: never skip contract hash or allowed-files scope checks when contract is null/incomplete.
  if (
    !contract ||
    typeof contract !== 'object' ||
    !SHA64_RE.test(contract.hash ?? '') ||
    !Array.isArray(contract['allowed-files']) ||
    contract['allowed-files'].length === 0
  ) {
    return {
      valid: false,
      state: 'invalid',
      code: 'contract_gate_output_missing',
      reason: 'Gate-validated contract hash and allowed-files are required for contract-as-grant',
    };
  }
  if (approval.hash !== contract.hash) {
    return {
      valid: false,
      state: 'invalid',
      code: 'contract_hash_mismatch',
      reason: `Approval hash ${String(approval.hash).slice(0, 8)} does not match gate-validated contract hash ${contract.hash.slice(0, 8)}`,
    };
  }
  if (filesTruncated) {
    return {
      valid: false,
      state: 'invalid',
      code: 'files_truncated',
      reason: 'fail closed: PR file list may be truncated at the 3000-file API limit',
    };
  }

  const lockCheck = checkNoLockedPaths(files, lockedPatterns);
  if (!lockCheck.ok) {
    return {
      valid: false,
      state: 'invalid',
      code: lockCheck.code,
      reason: lockCheck.reason,
    };
  }

  const ptRes = await verifyPlannerTestsUnchanged(approval.plannerTests, readFileAtHead);
  if (!ptRes.ok) {
    return {
      valid: false,
      state: 'invalid',
      code: ptRes.code,
      reason: ptRes.reason,
    };
  }

  const scopeRes = scopeContract(
    { ...contract, plannerTests: approval.plannerTests },
    files,
    { verifiedPlannerTests: ptRes.verifiedPlannerTests },
  );
  if (scopeRes.status === 'fail') {
    return {
      valid: false,
      state: 'invalid',
      code: 'scope_exceeded',
      reason: scopeRes.message,
    };
  }

  return {
    valid: true,
    state: 'valid',
    code: 'valid',
    grantType: 'contract',
    grantExp: approval.exp,
    ticket,
    hash: approval.hash,
    reason: `Contract-as-grant verified for ${ticket} (${approval.hash.slice(0, 8)}), expires ${approval.exp}.`,
  };
}
