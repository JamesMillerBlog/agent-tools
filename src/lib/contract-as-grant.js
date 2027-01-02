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
export const CONTRACT_GATE_WORKFLOW_PATH = '.github/workflows/contract-gate.yml';
export const CONTRACT_GATE_WORKFLOW_EVENT = 'pull_request_target';
const CONTRACT_GATE_CHECK_NAME = 'contract-gate-enrolled';
const CONTRACT_GATE_ACTIONS_APP_ID = 15368;
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
export const MAX_ANNOTATION_MESSAGE_LENGTH = 4096;
export const MAX_ANNOTATION_CHUNK_LENGTH = 3500;
const MAX_ANNOTATION_PARTS = 50;

const SHA40_RE = /^[a-f0-9]{40}$/;
const SHA64_RE = /^[a-f0-9]{64}$/;
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;
const OUTPUT_KEYS = ['allowedFiles', 'hash', 'head', 'repo', 'ticket', 'v'];
const OUTPUT_KEYS_WITH_RESTRICTED = [
  'allowedFiles',
  'hash',
  'head',
  'repo',
  'restrictedFiles',
  'ticket',
  'v',
];
const MAX_RESTRICTED_FILES = 256;
const MULTIPART_KEYS = ['d', 'i', 'n', 'p', 'v'];
const IS_CANONICAL_ISO = (value) =>
  typeof value === 'string' &&
  /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) &&
  new Date(value).toISOString() === value;

function isLiteralRepoPath(p) {
  if (typeof p !== 'string' || !p || p.startsWith('/') || p.includes('\\') || /[*?]/.test(p)) {
    return false;
  }
  if (p.startsWith('test/plan-')) return false;
  const parts = p.split('/');
  if (parts.some((seg) => !seg || seg === '.' || seg === '..')) return false;
  return true;
}

function validateRestrictedFiles(restrictedFiles, allowedFiles, locked = LOCKED) {
  if (!Array.isArray(restrictedFiles) || restrictedFiles.length === 0 || restrictedFiles.length > MAX_RESTRICTED_FILES) {
    throw new Error('restrictedFiles must be a non-empty array of 1..256 entries');
  }
  const seen = new Set();
  for (const p of restrictedFiles) {
    if (!isLiteralRepoPath(p)) {
      throw new Error(`restrictedFiles entry must be a literal repo-relative path: ${String(p)}`);
    }
    if (seen.has(p)) {
      throw new Error(`duplicate restrictedFiles entry: ${p}`);
    }
    if (!locked.some((lock) => matchesContractGlob(lock, p))) {
      throw new Error(`restrictedFiles entry does not match any locked pattern: ${p}`);
    }
    if (!Array.isArray(allowedFiles) || !allowedFiles.includes(p)) {
      throw new Error(`restrictedFiles entry must be explicitly listed in allowedFiles: ${p}`);
    }
    seen.add(p);
  }
  return [...seen].sort();
}

export async function verifyContractGateCheckRunProvenance({
  repo,
  head,
  checkRun,
  prNumber,
  fetchJson,
} = {}) {
  const fail = (reason) => ({
    ok: false,
    code: 'contract_gate_provenance_failed',
    reason,
  });

  if (typeof repo !== 'string' || !REPO_RE.test(repo)) {
    return fail('invalid repository identifier for contract-gate check-run provenance');
  }
  if (!SHA40_RE.test(head ?? '')) {
    return fail('invalid head SHA for contract-gate check-run provenance');
  }
  if (typeof fetchJson !== 'function') {
    return fail('missing provenance fetcher for contract-gate check-run provenance');
  }
  if (
    !checkRun ||
    typeof checkRun !== 'object' ||
    Array.isArray(checkRun) ||
    !Number.isSafeInteger(checkRun.id) ||
    checkRun.id <= 0
  ) {
    return fail('invalid contract-gate-enrolled check run object for provenance verification');
  }
  if (checkRun.name !== CONTRACT_GATE_CHECK_NAME) {
    return fail(`unexpected check run name ${String(checkRun.name)} for contract-gate provenance`);
  }
  if (checkRun.app?.id !== CONTRACT_GATE_ACTIONS_APP_ID) {
    return fail(`check run app id ${String(checkRun.app?.id)} does not match GitHub Actions app for provenance`);
  }
  if (checkRun.status !== 'completed' || checkRun.conclusion !== 'success') {
    return fail('contract-gate-enrolled check run is not completed successfully for provenance');
  }
  if (checkRun.head_sha !== undefined && checkRun.head_sha !== head) {
    return fail(`contract-gate-enrolled check run head_sha does not match ${head.slice(0, 7)} for provenance`);
  }

  let job;
  try {
    job = await fetchJson(`/repos/${repo}/actions/jobs/${checkRun.id}`);
  } catch (err) {
    const detail = err instanceof Error && err.message ? `: ${err.message}` : '';
    return fail(`could not resolve Actions job ${checkRun.id} for contract-gate check-run provenance${detail}`);
  }
  if (!job || typeof job !== 'object' || Array.isArray(job)) {
    return fail(`invalid Actions job response for ${checkRun.id} during contract-gate provenance check`);
  }
  if (job.id !== checkRun.id) {
    return fail(`Actions job id ${String(job.id)} does not match check run id ${checkRun.id} for provenance`);
  }
  if (job.name !== CONTRACT_GATE_CHECK_NAME) {
    return fail(`Actions job name ${String(job.name)} does not match ${CONTRACT_GATE_CHECK_NAME} for provenance`);
  }
  const expectedCheckRunUrl = `https://api.github.com/repos/${repo}/check-runs/${checkRun.id}`;
  if (job.check_run_url !== expectedCheckRunUrl) {
    return fail(`Actions job check_run_url does not match expected check run URL for provenance`);
  }
  if (job.head_sha !== head) {
    return fail(`Actions job head_sha does not match ${head.slice(0, 7)} for provenance`);
  }
  if (job.status !== 'completed' || job.conclusion !== 'success') {
    return fail('Actions job is not completed successfully for contract-gate provenance');
  }
  if (!Number.isSafeInteger(job.run_id) || job.run_id <= 0) {
    return fail(`Actions job ${checkRun.id} has invalid run_id for contract-gate provenance`);
  }

  let run;
  try {
    run = await fetchJson(`/repos/${repo}/actions/runs/${job.run_id}`);
  } catch (err) {
    const detail = err instanceof Error && err.message ? `: ${err.message}` : '';
    return fail(`could not resolve workflow run ${job.run_id} for contract-gate check-run provenance${detail}`);
  }
  if (!run || typeof run !== 'object' || Array.isArray(run)) {
    return fail(`invalid workflow run response for ${job.run_id} during contract-gate provenance check`);
  }
  if (run.id !== job.run_id) {
    return fail(`workflow run id ${String(run.id)} does not match job run_id ${job.run_id} for provenance`);
  }
  if (run.path !== CONTRACT_GATE_WORKFLOW_PATH) {
    return fail(`workflow run path ${String(run.path)} is not ${CONTRACT_GATE_WORKFLOW_PATH} for provenance`);
  }
  if (run.event !== CONTRACT_GATE_WORKFLOW_EVENT) {
    return fail(`workflow run event ${String(run.event)} is not ${CONTRACT_GATE_WORKFLOW_EVENT} for provenance`);
  }
  if (run.repository?.full_name !== repo) {
    return fail(`workflow run repository ${String(run.repository?.full_name)} does not match ${repo} for provenance`);
  }
  const headMatchesDirect = run.head_sha === head;
  const headMatchesPr =
    Array.isArray(run.pull_requests) &&
    run.pull_requests.some(
      (p) => p?.head?.sha === head && (prNumber === undefined || p?.number === prNumber),
    );
  if (!headMatchesDirect && !headMatchesPr) {
    return fail(`workflow run ${job.run_id} is not bound to head SHA ${head.slice(0, 7)} for provenance`);
  }

  return {
    ok: true,
    checkRunId: checkRun.id,
    jobId: job.id,
    runId: run.id,
    workflowPath: run.path,
    event: run.event,
  };
}

export function formatContractGateAnnotations({
  repo,
  ticket,
  head,
  hash,
  allowedFiles,
  restrictedFiles,
  locked = LOCKED,
}) {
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
  const validatedRestricted =
    restrictedFiles !== undefined
      ? validateRestrictedFiles(restrictedFiles, allowedFiles, locked)
      : undefined;
  const validated = allowedFiles.map((glob) =>
    validateContractGlob(glob, locked, [], validatedRestricted ?? []),
  );
  const payload = canonicalContract({
    v: 1,
    repo,
    ticket,
    head,
    hash,
    allowedFiles: validated,
    ...(validatedRestricted !== undefined ? { restrictedFiles: validatedRestricted } : {}),
  });
  if (Buffer.byteLength(payload, 'utf8') <= MAX_ANNOTATION_MESSAGE_LENGTH) {
    return [`::notice title=${CONTRACT_GATE_OUTPUT_TITLE}::${payload}`];
  }
  const encoded = Buffer.from(payload, 'utf8').toString('base64url');
  const payloadHash = createHash('sha256').update(payload, 'utf8').digest('hex');
  const chunks = [];
  for (let offset = 0; offset < encoded.length; offset += MAX_ANNOTATION_CHUNK_LENGTH) {
    chunks.push(encoded.slice(offset, offset + MAX_ANNOTATION_CHUNK_LENGTH));
  }
  if (chunks.length > MAX_ANNOTATION_PARTS) {
    throw new Error(`contract gate annotation exceeds maximum ${MAX_ANNOTATION_PARTS} parts`);
  }
  return chunks.map((chunk, idx) => {
    const partPayload = canonicalContract({
      v: 2,
      p: payloadHash,
      n: chunks.length,
      i: idx + 1,
      d: chunk,
    });
    return `::notice title=${CONTRACT_GATE_OUTPUT_TITLE}::${partPayload}`;
  });
}

export function formatContractGateAnnotation(input) {
  return formatContractGateAnnotations(input).join('\n');
}

function validateContractGatePayload(parsed, expected = {}) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, code: 'contract_gate_output_invalid', reason: 'annotation payload is not an object' };
  }
  const keys = Object.keys(parsed).sort();
  const keyStr = keys.join(',');
  if (keyStr !== OUTPUT_KEYS.join(',') && keyStr !== OUTPUT_KEYS_WITH_RESTRICTED.join(',')) {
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
  let restrictedFiles;
  if (parsed.restrictedFiles !== undefined) {
    try {
      restrictedFiles = validateRestrictedFiles(parsed.restrictedFiles, parsed.allowedFiles, LOCKED);
    } catch (err) {
      return {
        ok: false,
        code: 'contract_gate_output_invalid',
        reason: `annotation restrictedFiles invalid: ${err instanceof Error ? err.message : 'invalid restrictedFiles'}`,
      };
    }
  }
  let allowedFiles;
  try {
    allowedFiles = parsed.allowedFiles.map((glob) =>
      validateContractGlob(glob, LOCKED, [], restrictedFiles ?? []),
    );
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
    ...(restrictedFiles !== undefined ? { restrictedFiles } : {}),
    contract: {
      hash: parsed.hash,
      'allowed-files': allowedFiles,
      ...(restrictedFiles !== undefined ? { 'restricted-files': restrictedFiles } : {}),
    },
  };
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
  if (matches.length === 1) {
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
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && parsed.v === 2) {
      return {
        ok: false,
        code: 'contract_gate_output_invalid',
        reason: `incomplete multipart ${CONTRACT_GATE_OUTPUT_TITLE} annotation`,
      };
    }
    return validateContractGatePayload(parsed, expected);
  }
  const parts = new Map();
  let expectedTotal = null;
  let expectedHash = null;
  for (const ann of matches) {
    let part;
    try {
      part = contractJSON(ann.message);
    } catch {
      return {
        ok: false,
        code: 'contract_gate_output_invalid',
        reason: `malformed JSON in multipart ${CONTRACT_GATE_OUTPUT_TITLE} annotation`,
      };
    }
    if (!part || typeof part !== 'object' || Array.isArray(part)) {
      return { ok: false, code: 'contract_gate_output_invalid', reason: 'multipart annotation part is not an object' };
    }
    const keys = Object.keys(part).sort();
    if (keys.join(',') !== MULTIPART_KEYS.join(',') || part.v !== 2) {
      return { ok: false, code: 'contract_gate_output_invalid', reason: 'invalid or mixed multipart annotation part' };
    }
    if (!SHA64_RE.test(part.p ?? '')) {
      return { ok: false, code: 'contract_gate_output_invalid', reason: 'multipart annotation payload hash invalid' };
    }
    if (
      !Number.isSafeInteger(part.n) ||
      part.n < 2 ||
      part.n > MAX_ANNOTATION_PARTS ||
      !Number.isSafeInteger(part.i) ||
      part.i < 1 ||
      part.i > part.n
    ) {
      return { ok: false, code: 'contract_gate_output_invalid', reason: 'multipart annotation part index invalid' };
    }
    if (typeof part.d !== 'string' || !part.d || !BASE64URL_RE.test(part.d)) {
      return { ok: false, code: 'contract_gate_output_invalid', reason: 'multipart annotation chunk invalid' };
    }
    if (expectedTotal === null) {
      expectedTotal = part.n;
      expectedHash = part.p;
    } else if (part.n !== expectedTotal || part.p !== expectedHash) {
      return { ok: false, code: 'contract_gate_output_invalid', reason: 'inconsistent multipart annotation metadata' };
    }
    if (parts.has(part.i)) {
      return { ok: false, code: 'contract_gate_output_invalid', reason: `duplicate multipart annotation part ${part.i}` };
    }
    parts.set(part.i, part.d);
  }
  if (parts.size !== expectedTotal) {
    return {
      ok: false,
      code: 'contract_gate_output_invalid',
      reason: `missing multipart annotation parts: got ${parts.size} of ${expectedTotal}`,
    };
  }
  const chunks = [];
  for (let i = 1; i <= expectedTotal; i++) {
    if (!parts.has(i)) {
      return { ok: false, code: 'contract_gate_output_invalid', reason: `missing multipart annotation part ${i}` };
    }
    chunks.push(parts.get(i));
  }
  const combined = chunks.join('');
  if (!BASE64URL_RE.test(combined) || combined.length % 4 === 1) {
    return { ok: false, code: 'contract_gate_output_invalid', reason: 'multipart annotation encoding invalid' };
  }
  const decodedBytes = Buffer.from(combined, 'base64url');
  if (decodedBytes.toString('base64url') !== combined) {
    return { ok: false, code: 'contract_gate_output_invalid', reason: 'noncanonical multipart annotation encoding' };
  }
  const rawPayload = decodedBytes.toString('utf8');
  const actualHash = createHash('sha256').update(rawPayload, 'utf8').digest('hex');
  if (actualHash !== expectedHash) {
    return { ok: false, code: 'contract_gate_output_invalid', reason: 'multipart annotation payload digest mismatch' };
  }
  let parsed;
  try {
    parsed = contractJSON(rawPayload);
  } catch {
    return {
      ok: false,
      code: 'contract_gate_output_invalid',
      reason: `malformed reassembled JSON in ${CONTRACT_GATE_OUTPUT_TITLE} annotation`,
    };
  }
  return validateContractGatePayload(parsed, expected);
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

export function checkNoLockedPaths(
  files,
  lockedPatterns = LOCKED,
  { restrictedGrantVerified = false, restrictedFiles = [] } = {},
) {
  if (!Array.isArray(files)) {
    return { ok: false, code: 'locked_path_changed', reason: 'PR changed files unavailable' };
  }
  const restrictedSet = new Set();
  if (restrictedGrantVerified === true && Array.isArray(restrictedFiles)) {
    for (const p of restrictedFiles) {
      if (!isLiteralRepoPath(p)) {
        return {
          ok: false,
          code: 'locked_path_changed',
          reason: `invalid non-literal restrictedFiles entry: ${String(p)}`,
        };
      }
      restrictedSet.add(p);
    }
  }
  for (const file of files) {
    const paths = [file?.filename, ...(file?.previous_filename ? [file.previous_filename] : [])];
    for (const p of paths) {
      if (typeof p !== 'string' || !p) continue;
      for (const pattern of lockedPatterns) {
        if (matchesContractGlob(pattern, p)) {
          if (restrictedGrantVerified === true && restrictedSet.has(p)) {
            continue;
          }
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

export function hasRestrictedContractApproval(approval) {
  if (!approval || approval.mergeGrant !== true) return false;
  if (approval.permissions !== undefined) {
    return approval.permissions?.approvePlans === true && approval.permissions?.mergeWhenReady === true;
  }
  return true;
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
  restrictedGrantVerified = false,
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

  const contractRestrictedFiles = Array.isArray(contract?.['restricted-files'])
    ? contract['restricted-files']
    : [];
  const effectiveRestrictedGrantVerified =
    restrictedGrantVerified === true &&
    hasRestrictedContractApproval(approval) &&
    contractRestrictedFiles.length > 0 &&
    contractRestrictedFiles.every((p) => contract['allowed-files'].includes(p));

  const lockCheck = checkNoLockedPaths(files, lockedPatterns, {
    restrictedGrantVerified: effectiveRestrictedGrantVerified,
    restrictedFiles: contractRestrictedFiles,
  });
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
    restrictedFiles: contractRestrictedFiles,
    restrictedAuthorized: effectiveRestrictedGrantVerified,
    reason: `Contract-as-grant verified for ${ticket} (${approval.hash.slice(0, 8)}), expires ${approval.exp}.`,
  };
}
