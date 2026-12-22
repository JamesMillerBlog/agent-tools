// Portable contract schema used by Node and the passkey page. No credentials or I/O.
export const CONTRACT_GRANT_PREFIX = "sdlc-contract-grant-v1";
export function contractGrantPayload(grant) {
  return `${CONTRACT_GRANT_PREFIX}\n${canonicalContract({ kind: grant.kind, repo: grant.repo, ticket: grant.ticket, hash: grant.hash, approvedAt: grant.approvedAt, exp: grant.exp })}`;
}
export const CONTRACT_LIMIT = 64 * 1024;
export const TICKET = /^[A-Z][A-Z0-9]*-\d+$/;
export const LOCKED = [
  ".github/workflows/**",
  ".github/CODEOWNERS",
  ".sdlc/**",
  "rules/**",
  "orca.yaml",
  "image.lock",
  ".mergify.yml",
  "bin/grant-valid.mjs",
  "bin/grant-verify.mjs",
  "src/lib/grant.js",
  "src/lib/protected.js",
  "src/lib/attest.js",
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
const exact = (value, keys) =>
  value &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  Object.keys(value).sort().join(",") === [...keys].sort().join(",");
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
// Deliberately bounded glob language: fixed directory prefix; wildcards only in
// final filename or a final /**. No brace/extglob/character classes/negation.
export function validateContractGlob(glob, locked = LOCKED) {
  if (!text(glob, 512) || !clean(glob) || /[^A-Za-z0-9_.?*/-]/.test(glob))
    throw new Error("invalid scope glob/path");
  const parts = glob.split("/");
  if (
    parts.slice(0, -1).some((part) => /[*?]/.test(part)) ||
    (parts.length === 1 && /[*?]/.test(glob)) ||
    (glob.includes("**") && parts.at(-1) !== "**")
  )
    throw new Error("whole-repo or unbounded scope glob refused");
  const prefix = parts.length > 1 ? `${parts.slice(0, -1).join("/")}/` : "";
  for (const lock of locked) {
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
  return glob;
}
export function validateContract(ticket, value, locked = LOCKED) {
  if (
    !TICKET.test(ticket) ||
    !exact(value, ["v", "requirements", "allowed-files"]) ||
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
  const allow = [
    ...new Set(
      value["allowed-files"].map((glob) => validateContractGlob(glob, locked)),
    ),
  ].sort();
  return { v: 1, ticket, requirements, "allowed-files": allow };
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
