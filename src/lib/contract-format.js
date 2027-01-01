// Portable contract schema used by Node and the passkey page. No credentials or I/O.
export const CONTRACT_GRANT_PREFIX = "sdlc-contract-grant-v1";
export const CONTRACT_BATCH_PREFIX = "sdlc-contract-batch-v1";
export const PLAN_RECORD_PREFIX = "sdlc-plan-record-v1";
export const MAX_BATCH_CONTRACTS = 30;
export function contractGrantPayload(grant) {
  const payload = {
    kind: grant.kind,
    repo: grant.repo,
    ticket: grant.ticket,
    hash: grant.hash,
    approvedAt: grant.approvedAt,
    exp: grant.exp,
  };
  if (grant.mergeGrant === true) payload.mergeGrant = true;
  if (Array.isArray(grant.plannerTests)) payload.plannerTests = grant.plannerTests;
  return `${CONTRACT_GRANT_PREFIX}\n${canonicalContract(payload)}`;
}
export const CONTRACT_LIMIT = 64 * 1024;
export const TICKET = /^[A-Z][A-Z0-9]*-\d+$/;
export const DEFAULT_FORBIDDEN_FILES = ["bin/**", "relay/**", ".github/**"];
export const LOCKED = [
  ".github/workflows/**",
  ".github/CODEOWNERS",
  ".sdlc/**",
  "rules/**",
  "orca.yaml",
  "image.lock",
  "bin/grant-valid.mjs",
  "bin/grant-verify.mjs",
  "src/lib/grant.js",
  "src/lib/protected.js",
  "src/lib/attest.js",
  "src/lib/plan-record.js",
  "src/lib/restricted-grant.js",
  "bin/merge-pr.mjs",
  "bin/merge-pr.sh",
  "image/**",
  "relay/**",
  "grant-page-src/**",
  "grant-page/**",
  "src/commands/ci.js",
  "patches/cp2/**",
  "patches/cp2b/**",
  "patches/cp5/**",
];
export function canonicalContract(value) {
  if (Array.isArray(value))
    return `[${value.map(canonicalContract).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalContract(value[key])}`)
      .join(",")}}`;
  return JSON.stringify(value);
}
const placeholder = (value) =>
  /^(?:todo|tbd|n\/a|none|placeholder|replace(?:_.*)?|\.\.\.)$/i.test(
    value.trim(),
  );
const text = (value, max) =>
  typeof value === "string" &&
  value.length > 0 &&
  value.length <= max &&
  !/[\x00-\x1f\x7f-\x9f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/.test(
    value,
  );
const clean = (path) =>
  typeof path === "string" &&
  !path.includes("\\") &&
  path.split("/").every((part) => part && part !== "." && part !== "..") &&
  !path.startsWith("/");
const exact = (value, keys) =>
  value &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  Object.keys(value).sort().join(",") === [...keys].sort().join(",");
export function matchesContractGlob(glob, path) {
  if (!clean(path)) return false;
  const parts = glob
    .split("/")
    .map((part) =>
      part === "**"
        ? ".+"
        : [...part]
            .map((char) =>
              char === "*"
                ? "[^/]*"
                : char === "?"
                  ? "[^/]"
                  : char.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
            )
            .join(""),
    );
  return new RegExp(`^${parts.join("/")}$`).test(path);
}
// Conservative static overlap check for two single-segment glob patterns (* and ?).
function segmentPatternsOverlap(a, b) {
  const memo = new Map();
  const dp = (i, j) => {
    const key = `${i}:${j}`;
    if (memo.has(key)) return memo.get(key);
    let res = false;
    if (i === a.length && j === b.length) {
      res = true;
    } else if (i < a.length && a[i] === "*") {
      res = dp(i + 1, j) || (j < b.length && dp(i, j + 1));
    } else if (j < b.length && b[j] === "*") {
      res = dp(i, j + 1) || (i < a.length && dp(i + 1, j));
    } else if (i < a.length && j < b.length) {
      res = (a[i] === "?" || b[j] === "?" || a[i] === b[j]) && dp(i + 1, j + 1);
    }
    memo.set(key, res);
    return res;
  };
  return dp(0, 0);
}
// Overlap check for bounded contract globs (fixed directory prefix; wildcards
// only in the final segment or a trailing /**).
export function globsOverlap(a, b) {
  if (matchesContractGlob(a, b) || matchesContractGlob(b, a)) return true;
  const pa = a.split("/");
  const pb = b.split("/");
  const aDeep = pa.at(-1) === "**";
  const bDeep = pb.at(-1) === "**";
  const aPrefix = pa.slice(0, -1);
  const bPrefix = pb.slice(0, -1);
  const isPrefix = (short, long) =>
    short.length <= long.length && short.every((seg, i) => seg === long[i]);
  if (aDeep && bDeep) return isPrefix(aPrefix, bPrefix) || isPrefix(bPrefix, aPrefix);
  if (aDeep) return isPrefix(aPrefix, bPrefix);
  if (bDeep) return isPrefix(bPrefix, aPrefix);
  if (aPrefix.length !== bPrefix.length) return false;
  if (!aPrefix.every((seg, i) => seg === bPrefix[i])) return false;
  return segmentPatternsOverlap(pa.at(-1), pb.at(-1));
}
function checkBoundedGlob(glob) {
  if (!text(glob, 512) || !clean(glob) || /[^A-Za-z0-9_.?*/-]/.test(glob))
    throw new Error("invalid scope glob/path");
  const parts = glob.split("/");
  if (
    parts.slice(0, -1).some((part) => /[*?]/.test(part)) ||
    (parts.length === 1 && /[*?]/.test(glob)) ||
    (glob.includes("**") && parts.at(-1) !== "**")
  )
    throw new Error("whole-repo or unbounded scope glob refused");
  return parts;
}
// Validates a forbidden-files glob with the same hygiene/bounded rules as
// validateContractGlob, without rejecting LOCKED paths.
export function validateForbiddenGlob(glob) {
  checkBoundedGlob(glob);
  return glob;
}
// Deliberately bounded glob language: fixed directory prefix; wildcards only in
// final filename or a final /**. No brace/extglob/character classes/negation.
// A literal locked path is accepted ONLY when it is explicitly listed in the
// contract's restricted-files (backed by a verified sdlc-restricted-grant-v1);
// globs over locked trees are always refused.
export function validateContractGlob(
  glob,
  locked = LOCKED,
  plannerTests = [],
  restrictedFiles = [],
) {
  const parts = checkBoundedGlob(glob);
  const prefix = parts.length > 1 ? `${parts.slice(0, -1).join("/")}/` : "";
  const literalRestricted =
    !/[*?]/.test(glob) && restrictedFiles.includes(glob);
  for (const lock of locked) {
    if (literalRestricted) break;
    const staticLock = lock.split(/[*?]/)[0];
    if (
      matchesContractGlob(glob, lock) ||
      matchesContractGlob(lock, glob) ||
      (glob.endsWith("/**") &&
        (staticLock.startsWith(prefix) || prefix.startsWith(staticLock))) ||
      (lock.endsWith("/**") &&
        (glob.startsWith(staticLock) ||
          (prefix && staticLock.startsWith(prefix))))
    )
      throw new Error("scope glob overlaps locked path");
  }
  if (glob.startsWith("test/plan-"))
    throw new Error("scope glob overlaps planner tests");
  for (const entry of plannerTests) {
    const p = typeof entry === "string" ? entry : entry?.path;
    if (typeof p === "string" && globsOverlap(glob, p))
      throw new Error("scope glob overlaps planner tests");
  }
  return glob;
}
const PLANNER_TEST_PATH_RE =
  /^(?:test|relay)\/[A-Za-z0-9_./-]+\.(?:test\.js|test\.mjs|acceptance\.mjs)$/;
const SHA256_HEX_RE = /^[a-f0-9]{64}$/;
export function validateContract(ticket, value, locked = LOCKED, options = {}) {
  const allowedKeys = new Set([
    "v",
    "requirements",
    "allowed-files",
    "forbidden-files",
    "restricted-files",
    "plannerTests",
  ]);
  const keys =
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.keys(value)
      : null;
  if (
    !TICKET.test(ticket) ||
    !keys ||
    keys.some((k) => !allowedKeys.has(k)) ||
    !["v", "requirements", "allowed-files"].every((k) => keys.includes(k)) ||
    value.v !== 1 ||
    !Array.isArray(value.requirements) ||
    !value.requirements.length ||
    value.requirements.length > 128 ||
    !Array.isArray(value["allowed-files"]) ||
    !value["allowed-files"].length ||
    value["allowed-files"].length > 256
  )
    throw new Error("invalid proof contract schema");
  const requirements = value.requirements
    .map((item) => {
      if (
        !exact(item, ["id", "claim", "check"]) ||
        !/^REQ-[A-Z0-9]+-\d+$/.test(item.id ?? "") ||
        typeof item.claim !== "string" ||
        !Array.isArray(item.check) ||
        !item.check.length ||
        item.check.length > 128
      )
        throw new Error("invalid contract requirement");
      const claim = item.claim.trim().replace(/\s+/g, " ");
      if (
        !text(claim, 4096) ||
        placeholder(claim) ||
        item.check.some(
          (arg) =>
            !text(arg, 4096) ||
            placeholder(arg) ||
            arg.startsWith("/") ||
            arg.includes("\\") ||
            arg.split("/").includes(".."),
        ) ||
        item.check[0].startsWith("-")
      )
        throw new Error("placeholder or invalid contract claim/check");
      return { id: item.id, claim, check: [...item.check] };
    })
    .sort((a, b) => a.id.localeCompare(b.id, "en"));
  if (new Set(requirements.map((item) => item.id)).size !== requirements.length)
    throw new Error("duplicate contract requirement");
  const hasForbidden = Object.prototype.hasOwnProperty.call(
    value,
    "forbidden-files",
  );
  let forbid;
  if (hasForbidden) {
    if (
      !Array.isArray(value["forbidden-files"]) ||
      !value["forbidden-files"].length ||
      value["forbidden-files"].length > 256
    )
      throw new Error("invalid forbidden-files schema");
    forbid = [
      ...new Set(value["forbidden-files"].map((glob) => validateForbiddenGlob(glob))),
    ].sort();
  }
  const hasPlannerTests = Object.prototype.hasOwnProperty.call(
    value,
    "plannerTests",
  );
  let plannerTests;
  if (hasPlannerTests) {
    if (
      !Array.isArray(value.plannerTests) ||
      !value.plannerTests.length ||
      value.plannerTests.length > 64
    )
      throw new Error("invalid plannerTests schema");
    const seenPaths = new Set();
    plannerTests = value.plannerTests
      .map((entry) => {
        if (
          !exact(entry, ["path", "sha256"]) ||
          !text(entry.path, 512) ||
          !clean(entry.path) ||
          /[*?]/.test(entry.path) ||
          !PLANNER_TEST_PATH_RE.test(entry.path) ||
          typeof entry.sha256 !== "string" ||
          !SHA256_HEX_RE.test(entry.sha256)
        )
          throw new Error("invalid plannerTests entry");
        if (seenPaths.has(entry.path))
          throw new Error("duplicate plannerTests path");
        seenPaths.add(entry.path);
        return { path: entry.path, sha256: entry.sha256 };
      })
      .sort((a, b) => a.path.localeCompare(b.path, "en"));
  }
  const allPlannerTests = [
    ...(options.plannerTests ?? []),
    ...(plannerTests ?? []),
  ];
  // restricted-files: the exact literal locked paths this contract may touch, each
  // backed at merge time by a verified sdlc-restricted-grant-v1 bound to the changed
  // locked files and their head blob SHAs. Globs are never accepted here, and
  // planner tests are never acceptable, whatever else the contract says.
  const hasRestricted = Object.prototype.hasOwnProperty.call(
    value,
    "restricted-files",
  );
  let restricted;
  if (hasRestricted) {
    if (
      !Array.isArray(value["restricted-files"]) ||
      !value["restricted-files"].length ||
      value["restricted-files"].length > 256
    )
      throw new Error("invalid restricted-files schema");
    restricted = [
      ...new Set(
        value["restricted-files"].map((path) => {
          if (typeof path !== "string" || !clean(path) || /[*?]/.test(path))
            throw new Error(
              "restricted-files entries must be exact literal paths, never globs",
            );
          if (!locked.some((lock) => matchesContractGlob(lock, path)))
            throw new Error("restricted-files path is not a locked path");
          return path;
        }),
      ),
    ].sort();
    for (const path of restricted) {
      if (path.startsWith("test/plan-"))
        throw new Error("restricted-files overlaps planner tests");
      for (const entry of allPlannerTests) {
        const p = typeof entry === "string" ? entry : entry?.path;
        if (typeof p === "string" && globsOverlap(path, p))
          throw new Error("restricted-files overlaps planner tests");
      }
      if (forbid?.some((glob) => globsOverlap(path, glob)))
        throw new Error("restricted-files overlaps forbidden-files");
    }
  }
  const allow = [
    ...new Set(
      value["allowed-files"].map((glob) =>
        validateContractGlob(glob, locked, allPlannerTests, restricted ?? []),
      ),
    ),
  ].sort();
  if (restricted) {
    for (const path of restricted) {
      if (!allow.includes(path))
        throw new Error(
          "restricted-files path must also be listed in allowed-files",
        );
    }
  }
  if (forbid) {
    for (const allowGlob of allow) {
      for (const forbidGlob of forbid) {
        if (globsOverlap(allowGlob, forbidGlob))
          throw new Error("allowed-files overlaps forbidden-files");
      }
    }
  }
  const result = { v: 1, ticket, requirements, "allowed-files": allow };
  if (hasForbidden) result["forbidden-files"] = forbid;
  if (hasRestricted) result["restricted-files"] = restricted;
  if (hasPlannerTests) result.plannerTests = plannerTests;
  return result;
}
// Reject duplicate JSON keys before accepting a parsed block, including escaped keys.
export function contractJSON(source) {
  let value;
  try {
    value = JSON.parse(source);
  } catch {
    throw new Error("malformed proof contract JSON");
  }
  const tokens =
    source.match(/"(?:\\.|[^"\\])*"|[{}[\]:,]|[^\s{}[\]:,]+/g) || [];
  const stack = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token === "{") stack.push(new Set());
    else if (token === "[") stack.push(null);
    else if (token === "}" || token === "]") stack.pop();
    else if (token.startsWith('"') && tokens[i + 1] === ":") {
      const key = JSON.parse(token);
      const keys = stack.at(-1);
      if (!keys || keys.has(key))
        throw new Error("duplicate contract JSON key");
      keys.add(key);
    }
  }
  return value;
}
export function validatePlannerTests(list) {
  if (!Array.isArray(list) || !list.length || list.length > 128)
    throw new Error("invalid plannerTests schema");
  const normalized = list.map((entry) => {
    if (
      !exact(entry, ["path", "sha256"]) ||
      !text(entry.path, 512) ||
      !clean(entry.path) ||
      /[*?]/.test(entry.path) ||
      typeof entry.sha256 !== "string" ||
      !SHA256_HEX_RE.test(entry.sha256)
    )
      throw new Error("invalid plannerTests entry");
    return { path: entry.path, sha256: entry.sha256 };
  });
  for (let i = 1; i < normalized.length; i++) {
    if (!(normalized[i - 1].path.localeCompare(normalized[i].path, "en") < 0))
      throw new Error("plannerTests must be strictly sorted and unique");
  }
  return normalized;
}
export function validateBatchScope(scope) {
  if (
    !exact(scope, ["kind", "label"]) ||
    !["tickets", "feature", "project", "label"].includes(scope.kind) ||
    !text(scope.label, 256)
  )
    throw new Error("invalid batch scope");
  return { kind: scope.kind, label: scope.label };
}
export function validateBatchPermissions(permissions) {
  if (
    !exact(permissions, [
      "approvePlans",
      "plannerAmendments",
      "mergeWhenReady",
    ]) ||
    typeof permissions.approvePlans !== "boolean" ||
    typeof permissions.plannerAmendments !== "boolean" ||
    typeof permissions.mergeWhenReady !== "boolean"
  )
    throw new Error("invalid batch permissions");
  if (
    !permissions.approvePlans &&
    !permissions.plannerAmendments &&
    !permissions.mergeWhenReady
  )
    throw new Error("at least one permission flag must be enabled");
  return {
    approvePlans: permissions.approvePlans,
    plannerAmendments: permissions.plannerAmendments,
    mergeWhenReady: permissions.mergeWhenReady,
  };
}
export function compareBatchEntries(a, b) {
  if (a.repo !== b.repo) return a.repo < b.repo ? -1 : 1;
  if (a.ticket !== b.ticket) return a.ticket < b.ticket ? -1 : 1;
  return 0;
}
export function validateBatchEntries(entries, allowedRepos) {
  if (
    !Array.isArray(entries) ||
    entries.length < 1 ||
    entries.length > MAX_BATCH_CONTRACTS
  )
    throw new Error("invalid batch entries count");
  const allowedEntryKeys = new Set([
    "repo",
    "ticket",
    "hash",
    "mergeGrant",
    "plannerTests",
  ]);
  const normalized = entries.map((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry))
      throw new Error("invalid batch entry");
    const keys = Object.keys(entry);
    if (
      keys.some((k) => !allowedEntryKeys.has(k)) ||
      typeof entry.repo !== "string" ||
      (Array.isArray(allowedRepos) && !allowedRepos.includes(entry.repo)) ||
      !TICKET.test(entry.ticket ?? "") ||
      typeof entry.hash !== "string" ||
      !SHA256_HEX_RE.test(entry.hash)
    )
      throw new Error("invalid batch entry");
    const item = { repo: entry.repo, ticket: entry.ticket, hash: entry.hash };
    if (Object.prototype.hasOwnProperty.call(entry, "mergeGrant")) {
      if (entry.mergeGrant !== true)
        throw new Error("invalid batch entry mergeGrant");
      item.mergeGrant = true;
    }
    if (Object.prototype.hasOwnProperty.call(entry, "plannerTests")) {
      item.plannerTests = validatePlannerTests(entry.plannerTests);
    }
    return item;
  });
  for (let i = 1; i < normalized.length; i++) {
    if (!(compareBatchEntries(normalized[i - 1], normalized[i]) < 0))
      throw new Error("batch entries must be strictly sorted and unique");
  }
  return normalized;
}
export function contractBatchPayload(batch) {
  const scope = validateBatchScope(batch.scope);
  const permissions = validateBatchPermissions(batch.permissions);
  const entries = batch.entries.map((entry) => {
    const item = { repo: entry.repo, ticket: entry.ticket, hash: entry.hash };
    if (entry.mergeGrant === true) item.mergeGrant = true;
    if (Array.isArray(entry.plannerTests))
      item.plannerTests = entry.plannerTests;
    return item;
  });
  return `${CONTRACT_BATCH_PREFIX}\n${canonicalContract({
    kind: "contract-batch",
    scope,
    permissions,
    entries,
    approvedAt: batch.approvedAt,
    exp: batch.exp,
  })}`;
}
export function planRecordPayload(record) {
  return `${PLAN_RECORD_PREFIX}\n${canonicalContract({
    kind: "plan-record",
    repo: record.repo,
    ticket: record.ticket,
    prevHash: record.prevHash,
    hash: record.hash,
    plannerTests: record.plannerTests,
    issuedAt: record.issuedAt,
    exp: record.exp,
  })}`;
}
export function parseContractBlock(ticket, description, locked = LOCKED) {
  if (typeof description !== "string" || description.length > 2 * 1024 * 1024)
    throw new Error("contract unavailable or description oversized");
  const headings = [...description.matchAll(/^## Proof contract[ \t]*\r?$/gm)];
  if (headings.length !== 1)
    throw new Error("exactly one Proof contract block required");
  const section = description.slice(headings[0].index + headings[0][0].length);
  const block = /^\s*```json\r?\n([\s\S]*?)\r?\n```[ \t]*(?:\r?\n|$)/.exec(
    section,
  );
  if (!block || new TextEncoder().encode(block[1]).length > CONTRACT_LIMIT)
    throw new Error("proof contract block malformed or oversized");
  return validateContract(ticket, contractJSON(block[1]), locked);
}
