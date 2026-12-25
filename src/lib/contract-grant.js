// Contract-specific WebAuthn assertion. Same registered passkey as merge grants;
// domain-separated signed challenge, never reinterpret a merge-head assertion.
import {
  createHash,
  createPublicKey,
  verify,
  timingSafeEqual,
} from "node:crypto";
import { ALLOWED_REPOS, MAX_GRANT_LIFETIME_MS } from "./grant.js";
import {
  CONTRACT_GRANT_PREFIX,
  CONTRACT_BATCH_PREFIX,
  PLAN_RECORD_PREFIX,
  canonicalContract,
  contractGrantPayload,
  contractBatchPayload,
  planRecordPayload,
  validateBatchScope,
  validateBatchPermissions,
  validateBatchEntries,
  validatePlannerTests,
  contractJSON,
  TICKET,
} from "./contract-format.js";
export { CONTRACT_GRANT_PREFIX, CONTRACT_BATCH_PREFIX, PLAN_RECORD_PREFIX };
const digest = (bytes) => createHash("sha256").update(bytes).digest();
export const contractChallenge = (grant) =>
  digest(contractGrantPayload(grant)).toString("base64url");
export const contractBatchChallenge = (batch) =>
  digest(contractBatchPayload(batch)).toString("base64url");
export const contractBatchHash = (batch) =>
  digest(contractBatchPayload(batch)).toString("hex");
export const encodeContractGrant = (grant) =>
  `${CONTRACT_GRANT_PREFIX} ${Buffer.from(JSON.stringify(grant)).toString("base64url")}`;
export const encodeContractBatchGrant = (batch) =>
  `${CONTRACT_BATCH_PREFIX} ${Buffer.from(JSON.stringify(batch)).toString("base64url")}`;
export const encodePlanRecord = (record) =>
  `${PLAN_RECORD_PREFIX} ${Buffer.from(JSON.stringify(record)).toString("base64url")}`;
const decode = (value) => {
  if (
    typeof value !== "string" ||
    !/^[A-Za-z0-9_-]+$/.test(value) ||
    value.length % 4 === 1
  )
    throw new Error("invalid assertion encoding");
  const bytes = Buffer.from(value, "base64url");
  if (bytes.toString("base64url") !== value)
    throw new Error("noncanonical assertion encoding");
  return bytes;
};
const REQUIRED_CONTRACT_GRANT_KEYS = [
  "kind",
  "repo",
  "ticket",
  "hash",
  "approvedAt",
  "exp",
  "credId",
  "authenticatorData",
  "clientDataJSON",
  "signature",
];
const BATCH_QUARTET_KEYS = [
  "batchHash",
  "batchScope",
  "permissions",
  "batchEntries",
];
const ALLOWED_CONTRACT_GRANT_KEYS = new Set([
  ...REQUIRED_CONTRACT_GRANT_KEYS,
  "mergeGrant",
  "plannerTests",
  ...BATCH_QUARTET_KEYS,
]);
const BATCH_GRANT_KEYS = [
  "kind",
  "scope",
  "permissions",
  "entries",
  "approvedAt",
  "exp",
  "credId",
  "authenticatorData",
  "clientDataJSON",
  "signature",
];
const PLAN_RECORD_KEYS = [
  "kind",
  "repo",
  "ticket",
  "prevHash",
  "hash",
  "plannerTests",
  "issuedAt",
  "exp",
  "keyId",
  "signature",
];
const isCanonicalIso = (value) =>
  typeof value === "string" &&
  /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) &&
  new Date(value).toISOString() === value;
function verifyPasskeyAssertion(
  grant,
  challengeStr,
  credential,
  now,
  options = {},
) {
  const enforceExpiry = options?.enforceExpiry === true;
  if (!Number.isFinite(now)) throw new Error("clock unavailable");
  for (const field of ["approvedAt", "exp"])
    if (!isCanonicalIso(grant[field]))
      throw new Error("invalid grant timestamp");
  const approved = Date.parse(grant.approvedAt),
    exp = Date.parse(grant.exp);
  if (
    approved > now ||
    (enforceExpiry && exp <= now) ||
    exp <= approved ||
    exp - approved > MAX_GRANT_LIFETIME_MS
  )
    throw new Error("contract grant expired or time invalid");
  if (grant.credId !== credential?.credentialId)
    throw new Error("unregistered passkey");
  const jwk = credential?.publicKeyJwk;
  if (
    jwk?.kty !== "EC" ||
    jwk.crv !== "P-256" ||
    jwk.d !== undefined ||
    (jwk.alg !== undefined && jwk.alg !== "ES256")
  )
    throw new Error("unsupported passkey");
  const key = createPublicKey({ key: jwk, format: "jwk" });
  const auth = decode(grant.authenticatorData),
    client = decode(grant.clientDataJSON),
    signature = decode(grant.signature);
  if (
    auth.length < 37 ||
    !verify("sha256", Buffer.concat([auth, digest(client)]), key, signature)
  )
    throw new Error("invalid passkey signature");
  let cd;
  try {
    cd = JSON.parse(client.toString("utf8"));
  } catch {
    throw new Error("invalid WebAuthn client data");
  }
  const want = Buffer.from(challengeStr),
    got = Buffer.from(typeof cd?.challenge === "string" ? cd.challenge : "");
  if (
    cd.type !== "webauthn.get" ||
    cd.crossOrigin === true ||
    cd.origin !== credential.origin ||
    want.length !== got.length ||
    !timingSafeEqual(want, got)
  )
    throw new Error("WebAuthn context mismatch");
  if (
    typeof credential.rpId !== "string" ||
    !auth.subarray(0, 32).equals(digest(credential.rpId)) ||
    (auth[32] & 5) !== 5
  )
    throw new Error("passkey RP, presence or verification mismatch");
}
export const MAX_CONTRACT_GRANT_LINE_BYTES = 16384;
export function parseContractGrant(line) {
  if (
    typeof line !== "string" ||
    Buffer.byteLength(line) > MAX_CONTRACT_GRANT_LINE_BYTES ||
    !line.startsWith(`${CONTRACT_GRANT_PREFIX} `)
  )
    throw new Error("invalid contract grant line");
  let grant;
  try {
    grant = contractJSON(
      decode(line.slice(CONTRACT_GRANT_PREFIX.length + 1).trim()).toString(
        "utf8",
      ),
    );
  } catch (error) {
    throw new Error(
      error instanceof Error && /duplicate/.test(error.message)
        ? "duplicate contract grant JSON key"
        : "malformed contract grant",
    );
  }
  if (!grant || typeof grant !== "object" || Array.isArray(grant))
    throw new Error("invalid contract grant schema");
  const keys = Object.keys(grant);
  if (
    keys.some((k) => !ALLOWED_CONTRACT_GRANT_KEYS.has(k)) ||
    !REQUIRED_CONTRACT_GRANT_KEYS.every((k) => keys.includes(k)) ||
    grant.kind !== "contract" ||
    !ALLOWED_REPOS.includes(grant.repo) ||
    !TICKET.test(grant.ticket ?? "") ||
    !/^[a-f0-9]{64}$/.test(grant.hash ?? "")
  )
    throw new Error("invalid contract grant schema");
  if (Object.prototype.hasOwnProperty.call(grant, "mergeGrant")) {
    if (grant.mergeGrant !== true)
      throw new Error("invalid contract grant mergeGrant");
  }
  if (Object.prototype.hasOwnProperty.call(grant, "plannerTests")) {
    validatePlannerTests(grant.plannerTests);
  }
  const presentBatchKeys = BATCH_QUARTET_KEYS.filter((k) =>
    Object.prototype.hasOwnProperty.call(grant, k),
  );
  if (presentBatchKeys.length > 0 && presentBatchKeys.length !== 4)
    throw new Error("partial batch fields in contract grant");
  if (presentBatchKeys.length === 4) {
    if (!/^[a-f0-9]{64}$/.test(grant.batchHash ?? ""))
      throw new Error("invalid contract grant batchHash");
    validateBatchScope(grant.batchScope);
    validateBatchPermissions(grant.permissions);
    validateBatchEntries(grant.batchEntries, ALLOWED_REPOS);
  }
  return grant;
}
export function parseContractBatchGrant(line) {
  if (
    typeof line !== "string" ||
    Buffer.byteLength(line) > MAX_CONTRACT_GRANT_LINE_BYTES ||
    !line.startsWith(`${CONTRACT_BATCH_PREFIX} `)
  )
    throw new Error("invalid contract batch grant line");
  let batch;
  try {
    batch = contractJSON(
      decode(line.slice(CONTRACT_BATCH_PREFIX.length + 1).trim()).toString(
        "utf8",
      ),
    );
  } catch (error) {
    throw new Error(
      error instanceof Error && /duplicate/.test(error.message)
        ? "duplicate contract batch grant JSON key"
        : "malformed contract batch grant",
    );
  }
  if (
    !batch ||
    typeof batch !== "object" ||
    Array.isArray(batch) ||
    Object.keys(batch).sort().join(",") !== [...BATCH_GRANT_KEYS].sort().join(",") ||
    batch.kind !== "contract-batch"
  )
    throw new Error("invalid contract batch grant schema");
  validateBatchScope(batch.scope);
  validateBatchPermissions(batch.permissions);
  validateBatchEntries(batch.entries, ALLOWED_REPOS);
  return batch;
}
export function verifyContractBatchGrant(line, credential, now) {
  try {
    const batch = parseContractBatchGrant(line);
    verifyPasskeyAssertion(batch, contractBatchChallenge(batch), credential, now, {
      enforceExpiry: true,
    });
    for (const entry of batch.entries) {
      materializeBatchEntryGrant(batch, entry);
    }
    return { valid: true, batch, batchHash: contractBatchHash(batch) };
  } catch (error) {
    return {
      valid: false,
      reason:
        error instanceof Error &&
        /materialized contract grant .* exceeds \d+ bytes/.test(error.message)
          ? error.message
          : "invalid, mismatched or expired scoped contract grant",
    };
  }
}
function buildBatchEntryGrant(batch, entry) {
  const matched = batch.entries.find(
    (item) =>
      item.repo === entry.repo &&
      item.ticket === entry.ticket &&
      item.hash === entry.hash &&
      canonicalContract(item.plannerTests ?? null) ===
        canonicalContract(entry.plannerTests ?? null) &&
      (item.mergeGrant === true) === (entry.mergeGrant === true),
  );
  if (!matched) throw new Error("entry not found in batch");
  const mergeGrant =
    batch.permissions.mergeWhenReady === true || matched.mergeGrant === true;
  const grant = {
    kind: "contract",
    repo: matched.repo,
    ticket: matched.ticket,
    hash: matched.hash,
    approvedAt: batch.approvedAt,
    exp: batch.exp,
    batchHash: contractBatchHash(batch),
    batchScope: batch.scope,
    permissions: batch.permissions,
    batchEntries: batch.entries,
    ...(mergeGrant ? { mergeGrant: true } : {}),
    ...(Array.isArray(matched.plannerTests)
      ? { plannerTests: matched.plannerTests }
      : {}),
    credId: batch.credId,
    authenticatorData: batch.authenticatorData,
    clientDataJSON: batch.clientDataJSON,
    signature: batch.signature,
  };
  return { grant, line: encodeContractGrant(grant) };
}
export function estimateMaterializedGrantBytes(
  batch,
  entry,
  assertionOverheadBytes = 0,
) {
  const { grant } = buildBatchEntryGrant(batch, entry);
  const worstCaseGrant = grant.mergeGrant
    ? grant
    : { ...grant, mergeGrant: true };
  return (
    Buffer.byteLength(encodeContractGrant(worstCaseGrant)) +
    assertionOverheadBytes
  );
}
export function materializeBatchEntryGrant(batch, entry) {
  const { grant, line } = buildBatchEntryGrant(batch, entry);
  const lineBytes = Buffer.byteLength(line);
  if (lineBytes > MAX_CONTRACT_GRANT_LINE_BYTES) {
    throw new Error(
      `materialized contract grant for ${grant.repo} ${grant.ticket} exceeds ${MAX_CONTRACT_GRANT_LINE_BYTES} bytes (${lineBytes} bytes)`,
    );
  }
  return { grant, line };
}
export function verifyContractGrant(
  line,
  credential,
  expected,
  now,
  options = {},
) {
  try {
    const grant = parseContractGrant(line);
    if (!Number.isFinite(now)) throw new Error("clock unavailable");
    for (const field of ["repo", "ticket", "hash"])
      if (grant[field] !== expected[field])
        throw new Error("contract identity mismatch");
    const assertionOptions =
      expected?.requireMergeGrant === true
        ? { ...options, enforceExpiry: true }
        : options;
    if (Object.prototype.hasOwnProperty.call(grant, "batchHash")) {
      const batch = {
        kind: "contract-batch",
        scope: grant.batchScope,
        permissions: grant.permissions,
        entries: grant.batchEntries,
        approvedAt: grant.approvedAt,
        exp: grant.exp,
      };
      if (grant.batchHash !== contractBatchHash(batch))
        throw new Error("batchHash mismatch");
      const entry = grant.batchEntries.find(
        (item) => item.repo === grant.repo && item.ticket === grant.ticket,
      );
      if (
        !entry ||
        entry.hash !== grant.hash ||
        canonicalContract(entry.plannerTests ?? null) !==
          canonicalContract(grant.plannerTests ?? null)
      )
        throw new Error("batch entry mismatch");
      const expectedMergeGrant =
        grant.permissions.mergeWhenReady === true || entry.mergeGrant === true;
      if ((grant.mergeGrant === true) !== expectedMergeGrant)
        throw new Error("mergeGrant permission mismatch");
      if (
        expected?.requireApprovePlans !== false &&
        grant.permissions.approvePlans !== true
      )
        throw new Error("approvePlans permission not granted");
      if (
        expected?.requireMergeGrant === true &&
        !(grant.mergeGrant === true && grant.permissions.mergeWhenReady === true)
      )
        throw new Error("mergeWhenReady permission not granted");
      verifyPasskeyAssertion(
        grant,
        contractBatchChallenge(batch),
        credential,
        now,
        assertionOptions,
      );
    } else {
      if (expected?.requireMergeGrant === true && grant.mergeGrant !== true)
        throw new Error("mergeGrant not granted");
      verifyPasskeyAssertion(
        grant,
        contractChallenge(grant),
        credential,
        now,
        assertionOptions,
      );
    }
    return { valid: true, grant, mergeGrant: grant.mergeGrant === true };
  } catch {
    return {
      valid: false,
      reason: "invalid, mismatched or expired contract approval",
    };
  }
}
export function parsePlanRecord(line) {
  if (
    typeof line !== "string" ||
    Buffer.byteLength(line) > MAX_CONTRACT_GRANT_LINE_BYTES ||
    !line.startsWith(`${PLAN_RECORD_PREFIX} `)
  )
    throw new Error("invalid plan record line");
  let record;
  try {
    record = contractJSON(
      decode(line.slice(PLAN_RECORD_PREFIX.length + 1).trim()).toString("utf8"),
    );
  } catch (error) {
    throw new Error(
      error instanceof Error && /duplicate/.test(error.message)
        ? "duplicate plan record JSON key"
        : "malformed plan record",
    );
  }
  if (
    !record ||
    typeof record !== "object" ||
    Array.isArray(record) ||
    Object.keys(record).sort().join(",") !==
      [...PLAN_RECORD_KEYS].sort().join(",") ||
    record.kind !== "plan-record" ||
    !ALLOWED_REPOS.includes(record.repo) ||
    !TICKET.test(record.ticket ?? "") ||
    !/^[a-f0-9]{64}$/.test(record.prevHash ?? "") ||
    !/^[a-f0-9]{64}$/.test(record.hash ?? "") ||
    typeof record.keyId !== "string" ||
    !record.keyId
  )
    throw new Error("invalid plan record schema");
  validatePlannerTests(record.plannerTests);
  return record;
}
export function verifyPlanRecord(line, plannerCredential, expected, now) {
  try {
    const record = parsePlanRecord(line);
    if (!Number.isFinite(now)) throw new Error("clock unavailable");
    if (!isCanonicalIso(record.issuedAt) || !isCanonicalIso(record.exp))
      throw new Error("invalid plan record timestamp");
    const issuedAt = Date.parse(record.issuedAt),
      exp = Date.parse(record.exp);
    if (
      issuedAt > now ||
      exp <= now ||
      exp <= issuedAt ||
      exp - issuedAt > MAX_GRANT_LIFETIME_MS
    )
      throw new Error("plan record expired or time invalid");
    if (record.keyId !== plannerCredential?.keyId)
      throw new Error("unregistered planner key");
    const jwk = plannerCredential?.publicKeyJwk;
    if (
      jwk?.kty !== "EC" ||
      jwk.crv !== "P-256" ||
      jwk.d !== undefined ||
      (jwk.alg !== undefined && jwk.alg !== "ES256")
    )
      throw new Error("unsupported planner key");
    const key = createPublicKey({ key: jwk, format: "jwk" });
    const sig = decode(record.signature);
    if (
      !verify(
        "sha256",
        Buffer.from(planRecordPayload(record), "utf8"),
        key,
        sig,
      )
    )
      throw new Error("invalid planner signature");
    if (
      record.repo !== expected?.repo ||
      record.ticket !== expected?.ticket ||
      record.hash !== expected?.hash ||
      (expected?.prevHash !== undefined &&
        record.prevHash !== expected.prevHash)
    )
      throw new Error("plan record identity mismatch");
    return { valid: true, record };
  } catch {
    return {
      valid: false,
      reason: "invalid, mismatched or expired plan record",
    };
  }
}
export function verifyScopedAmendment({
  scopeGrantLine,
  planRecordLine,
  passkeyCredential,
  plannerCredential,
  expected,
  now,
}) {
  try {
    if (typeof scopeGrantLine !== "string")
      throw new Error("missing scope grant");
    let scopeGrant, permissions, entries;
    if (scopeGrantLine.startsWith(`${CONTRACT_BATCH_PREFIX} `)) {
      const verdict = verifyContractBatchGrant(
        scopeGrantLine,
        passkeyCredential,
        now,
      );
      if (!verdict.valid) throw new Error(verdict.reason);
      scopeGrant = verdict.batch;
      permissions = scopeGrant.permissions;
      entries = scopeGrant.entries;
    } else if (scopeGrantLine.startsWith(`${CONTRACT_GRANT_PREFIX} `)) {
      const parsed = parseContractGrant(scopeGrantLine);
      if (!Object.prototype.hasOwnProperty.call(parsed, "batchHash"))
        throw new Error("single-ticket grant does not carry scoped permissions");
      const verdict = verifyContractGrant(
        scopeGrantLine,
        passkeyCredential,
        {
          repo: parsed.repo,
          ticket: parsed.ticket,
          hash: parsed.hash,
          requireApprovePlans: false,
        },
        now,
        { enforceExpiry: true },
      );
      if (!verdict.valid) throw new Error(verdict.reason);
      scopeGrant = verdict.grant;
      permissions = scopeGrant.permissions;
      entries = scopeGrant.batchEntries;
    } else {
      throw new Error("unsupported scope grant format");
    }
    if (permissions?.plannerAmendments !== true)
      throw new Error("plannerAmendments permission not granted");
    const scopeEntry = entries.find(
      (item) =>
        item.repo === expected?.repo && item.ticket === expected?.ticket,
    );
    if (!scopeEntry) throw new Error("ticket outside signed scope");
    const planVerdict = verifyPlanRecord(
      planRecordLine,
      plannerCredential,
      {
        repo: expected.repo,
        ticket: expected.ticket,
        prevHash: scopeEntry.hash,
        hash: expected.hash,
      },
      now,
    );
    if (!planVerdict.valid) throw new Error(planVerdict.reason);
    return {
      valid: true,
      scopeGrant,
      planRecord: planVerdict.record,
      mergeGrant: permissions.mergeWhenReady === true,
    };
  } catch (error) {
    return {
      valid: false,
      reason:
        error instanceof Error
          ? error.message
          : "invalid scoped amendment",
    };
  }
}
// Select newest valid contract approval for a repo/ticket (optional hash filter).
export function approvedContractForTicket(
  comments,
  credential,
  expected,
  now,
  options = {},
) {
  const valid = [];
  for (const comment of comments) {
    const lines =
      typeof comment?.body === "string"
        ? comment.body
            .split("\n")
            .filter((line) => line.startsWith(`${CONTRACT_GRANT_PREFIX} `))
        : [];
    if (lines.length !== 1) continue;
    let parsed;
    try {
      parsed = parseContractGrant(lines[0]);
    } catch {
      continue;
    }
    if (parsed.repo !== expected?.repo || parsed.ticket !== expected?.ticket) {
      continue;
    }
    if (expected?.hash !== undefined && parsed.hash !== expected.hash) {
      continue;
    }
    const verifyExpected = {
      repo: expected.repo,
      ticket: expected.ticket,
      hash: expected.hash ?? parsed.hash,
      ...(expected?.requireMergeGrant !== undefined
        ? { requireMergeGrant: expected.requireMergeGrant }
        : {}),
      ...(expected?.requireApprovePlans !== undefined
        ? { requireApprovePlans: expected.requireApprovePlans }
        : {}),
    };
    const verdict = verifyContractGrant(
      lines[0],
      credential,
      verifyExpected,
      now,
      options,
    );
    if (verdict.valid) valid.push(verdict.grant);
  }
  if (valid.length > 0) {
    return valid.sort(
      (a, b) => Date.parse(b.approvedAt) - Date.parse(a.approvedAt),
    )[0];
  }
  return null;
}

// Comments are untrusted transport. Signature, not author/display text, selects authority.
export function approvedContract(
  comments,
  credential,
  expected,
  now,
  options = {},
) {
  const valid = [];
  for (const comment of comments) {
    const lines =
      typeof comment?.body === "string"
        ? comment.body
            .split("\n")
            .filter((line) => line.startsWith(`${CONTRACT_GRANT_PREFIX} `))
        : [];
    if (lines.length !== 1) continue;
    const verdict = verifyContractGrant(
      lines[0],
      credential,
      expected,
      now,
      options,
    );
    if (verdict.valid) valid.push(verdict.grant);
  }
  if (valid.length > 0) {
    return valid.sort(
      (a, b) => Date.parse(b.approvedAt) - Date.parse(a.approvedAt),
    )[0];
  }
  if (!options?.plannerCredential) return null;
  const scopeLines = [];
  const planLines = [];
  for (const comment of comments) {
    if (typeof comment?.body !== "string") continue;
    const split = comment.body.split("\n");
    const grants = split.filter(
      (line) =>
        line.startsWith(`${CONTRACT_GRANT_PREFIX} `) ||
        line.startsWith(`${CONTRACT_BATCH_PREFIX} `),
    );
    if (grants.length === 1) scopeLines.push(grants[0]);
    const plans = split.filter((line) =>
      line.startsWith(`${PLAN_RECORD_PREFIX} `),
    );
    if (plans.length === 1) planLines.push(plans[0]);
  }
  const amended = [];
  for (const scopeGrantLine of scopeLines) {
    for (const planRecordLine of planLines) {
      const verdict = verifyScopedAmendment({
        scopeGrantLine,
        planRecordLine,
        passkeyCredential: credential,
        plannerCredential: options.plannerCredential,
        expected,
        now,
      });
      if (!verdict.valid) continue;
      if (
        canonicalContract(verdict.planRecord.plannerTests ?? null) !==
        canonicalContract(expected?.plannerTests ?? null)
      ) {
        continue;
      }
      amended.push({
        ...verdict.scopeGrant,
        hash: verdict.planRecord.hash,
        plannerTests: verdict.planRecord.plannerTests,
        approvedAt: verdict.scopeGrant.approvedAt,
        exp: new Date(
          Math.min(
            Date.parse(verdict.scopeGrant.exp),
            Date.parse(verdict.planRecord.exp),
          ),
        ).toISOString(),
        amendedAt: verdict.planRecord.issuedAt,
        amendedFrom: verdict.planRecord.prevHash,
        amended: true,
        planRecord: verdict.planRecord,
      });
    }
  }
  return (
    amended.sort(
      (a, b) => Date.parse(b.amendedAt) - Date.parse(a.amendedAt),
    )[0] ?? null
  );
}
