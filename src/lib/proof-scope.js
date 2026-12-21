// @ts-check
// REQ-PROOF-7: pre-declared change scope. The allowed scope is read from the trusted PR BASE
// commit (.sdlc/scope/<TICKET>.json), never from the PR head or body, and every path in the
// trusted base-to-head diff must fall inside it. This module is pure apart from the explicit
// git adapters at the bottom; gate wiring lives in patches/proofs-scope/ (ci.js is locked).
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { docsOnly } from "./proof-gate.js";

const exec = promisify(execFile);
export const TICKET = /^[A-Z][A-Z0-9]*-\d+$/;
const SHA = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const REGULAR = ["100644", "100755"];
const NOTHING = "000000";
const LIST_CAP = 5;
const PASS_CAP = 50;

/** Repo-relative, `/`-separated, no empty/`.`/`..` component, no backslash/NUL/absolute.
 * Never normalizes: a malformed path is refused, not rewritten into scope.
 * @param {any} path */
function cleanPath(path) {
  return (
    typeof path === "string" &&
    path.length > 0 &&
    path.length <= 4096 &&
    !path.includes("\\") &&
    !path.includes("\0") &&
    !path.startsWith("/") &&
    path.split("/").every((part) => part && part !== "." && part !== "..")
  );
}
/** Entry: exact file or directory prefix ending in `/`; no wildcards at all.
 * @param {any} entry */
function validEntry(entry) {
  if (typeof entry !== "string" || /[*?[\]{}]/.test(entry)) return false;
  return cleanPath(entry.endsWith("/") ? entry.slice(0, -1) : entry);
}
/** @param {any} scope */
export function validateScope(scope) {
  if (
    !scope ||
    typeof scope !== "object" ||
    scope.v !== 1 ||
    typeof scope.ticket !== "string" ||
    !Array.isArray(scope.allow) ||
    !scope.allow.length ||
    scope.allow.length > 1000
  )
    throw new Error("invalid scope declaration");
  for (const entry of scope.allow)
    if (!validEntry(entry)) throw new Error("invalid scope entry");
  return scope;
}
/** @param {string[]} allow @param {string} path */
function matchingEntry(allow, path) {
  return allow.find((entry) =>
    entry.endsWith("/") ? path.startsWith(entry) : path === entry,
  );
}
/** Normalize fixture (`path`, `oldPath`) and raw-diff (`paths`) shapes.
 * @param {any} change */
function sides(change) {
  if (Array.isArray(change?.paths)) return change.paths;
  return change?.oldPath === undefined
    ? [change?.path]
    : [change.oldPath, change?.path];
}
/** Regular-file transitions only (A from nothing, D to nothing, M same-or-exec bit).
 * @param {any} change */
export function validChange(change) {
  const { status, oldMode, newMode } = change ?? {};
  const regular = (/** @type {any} */ mode) => REGULAR.includes(mode);
  if (status === "A") return oldMode === NOTHING && regular(newMode);
  if (status === "D") return regular(oldMode) && newMode === NOTHING;
  if (["M", "R", "C"].includes(status)) return regular(oldMode) && regular(newMode);
  return false;
}
/** Pure rule engine. @param {{ticket:string, scope:any, changes:any[]}} input
 * @returns {{name:string,status:string,message:string}} */
export function evaluateScope({ ticket, scope, changes }) {
  const name = "scope";
  const fail = (/** @type {string} */ message) => ({ name, status: "fail", message });
  if (!Array.isArray(changes)) return fail("cannot read diff");
  if (scope == null) {
    const exempt = docsOnly(
      changes.map((change) => ({ ...change, paths: sides(change) })),
    );
    return exempt
      ? { name, status: "skip", message: `docs-only: ${changes.length} checked regular-file changes; no scope declared` }
      : fail("no allowed scope declared for this ticket in the trusted base");
  }
  try {
    validateScope(scope);
  } catch (error) {
    return fail(error instanceof Error ? error.message : "invalid scope declaration");
  }
  if (scope.ticket !== ticket) return fail("scope ticket does not match PR ticket");
  if (!changes.length) return fail("diff has no changed paths; refusing empty diff");
  const matched = new Map();
  const outside = new Set();
  const bad = [];
  for (const change of changes) {
    const paths = sides(change);
    if (!paths.length || !paths.every(cleanPath)) {
      bad.push(`invalid path: ${printable(paths.join(" -> "))}`);
      continue;
    }
    if (!validChange(change)) {
      bad.push(`non-regular (symlink, gitlink or unknown mode): ${printable(paths.at(-1))}`);
      continue;
    }
    for (const path of paths) {
      const entry = matchingEntry(scope.allow, path);
      if (entry === undefined) outside.add(path);
      else matched.set(path, entry);
    }
  }
  if (outside.size || bad.length) {
    const list = [...outside].map(printable);
    const shown = list.slice(0, LIST_CAP).join(", ");
    const more = list.length > LIST_CAP ? ` and ${list.length - LIST_CAP} more` : "";
    const parts = [];
    if (list.length) parts.push(`files outside allowed scope (${list.length}): ${shown}${more}`);
    parts.push(...bad.slice(0, LIST_CAP));
    if (bad.length > LIST_CAP) parts.push(`and ${bad.length - LIST_CAP} more refused`);
    return fail(parts.join("; "));
  }
  const rows = [...matched].map(([path, entry]) => `${printable(path)} (${entry})`);
  const tail = rows.length > PASS_CAP ? `; and ${rows.length - PASS_CAP} more` : "";
  return {
    name,
    status: "pass",
    message: `files changed: all within allowed scope (${matched.size} files, ${matched.size} in scope): ${rows.slice(0, PASS_CAP).join("; ")}${tail}`,
  };
}
/** Control characters and newlines never reach summaries. @param {any} text */
function printable(text) {
  return String(text).replace(/[\u0000-\u001f\u007f]/g, "?");
}
/** Trusted-boundary adapter. The loader gets ONLY ticket and base; never the head.
 * @param {{ticket:string, base:string, head:string}} input
 * @param {{load:(arg:{ticket:string,base:string})=>Promise<any>, changes:(arg:{base:string,head:string})=>Promise<any[]>}} deps */
export async function scopeCheck({ ticket, base, head }, deps) {
  const name = "scope";
  const fail = (/** @type {string} */ message) => ({ name, status: "fail", message });
  if (!TICKET.test(ticket ?? "") || !SHA.test(base ?? "") || !SHA.test(head ?? ""))
    return fail("scope inputs invalid (ticket or base/head SHA)");
  let scope;
  try {
    scope = await deps.load({ ticket, base });
  } catch {
    return fail("cannot read scope source at the trusted base; failing closed");
  }
  let changes;
  try {
    changes = await deps.changes({ base, head });
  } catch {
    return fail("cannot read trusted diff; failing closed");
  }
  return evaluateScope({ ticket, scope, changes });
}
/** One line for the proof summary. @param {{status:string,message:string}|null} check */
export function scopeSummaryLine(check) {
  if (!check) return "files changed: not evaluated at PR open (gate checks scope from trusted base)";
  if (check.status === "pass") {
    const head = /^files changed: all within allowed scope \(\d+ files, \d+ in scope\)/.exec(check.message);
    return head ? head[0] : "files changed: scope check passed";
  }
  if (check.status === "skip") return `files changed: scope skipped (${check.message.split(";")[0]})`;
  return check.message.slice(0, 300);
}

// ---- git adapters (production). Run in the gate's trusted checkout; read objects only. ----
/** @param {string} cwd @param {NodeJS.ProcessEnv} env @param {string[]} args */
async function git(cwd, env, args) {
  const { stdout } = await exec("git", ["-c", `safe.directory=${cwd}`, ...args], { cwd, env, maxBuffer: 8 * 1024 * 1024 });
  return stdout;
}
/** Scope file at the BASE commit. Absent path => null (no scope declared); any other git
 * failure or a non-regular blob throws (unavailable). @param {{cwd:string,env:NodeJS.ProcessEnv}} context */
export function baseScopeLoader(context) {
  return async (/** @type {{ticket:string,base:string}} */ { ticket, base }) => {
    if (!TICKET.test(ticket) || !SHA.test(base)) throw new Error("scope input invalid");
    const path = `.sdlc/scope/${ticket}.json`;
    const listing = await git(context.cwd, context.env, ["ls-tree", "-z", base, "--", path]);
    if (!listing) return null;
    const entry = /^(\d{6}) blob [a-f0-9]+\t(.+)\0$/.exec(listing);
    if (!entry || !REGULAR.includes(entry[1]) || entry[2] !== path) throw new Error("scope file not a regular blob");
    return JSON.parse(await git(context.cwd, context.env, ["show", `${base}:${path}`]));
  };
}
/** Raw trusted diff, renames split into delete+add so both sides are always listed.
 * Accepts every status letter so type changes reach the engine as non-regular.
 * @param {string} raw */
export function parseRawDiff(raw) {
  const tokens = raw.split("\0");
  if (tokens.pop() !== "") throw new Error("incomplete diff");
  const out = [];
  for (let i = 0; i < tokens.length; ) {
    const match = /^:(\d{6}) (\d{6}) [a-f0-9]{40,64} [a-f0-9]{40,64} ([A-Z])\d*$/.exec(tokens[i++]);
    const path = tokens[i++];
    if (!match || path === undefined || path === "") throw new Error("invalid diff");
    out.push({ oldMode: match[1], newMode: match[2], status: match[3], path });
  }
  return out;
}
/** @param {{cwd:string,env:NodeJS.ProcessEnv}} context */
export function gitScopeDiff(context) {
  return async (/** @type {{base:string,head:string}} */ { base, head }) => {
    if (!SHA.test(base) || !SHA.test(head)) throw new Error("diff refs invalid");
    return parseRawDiff(await git(context.cwd, context.env, ["diff", "--raw", "--no-abbrev", "-z", "--no-renames", `${base}...${head}`, "--"]));
  };
}
/** Gate entry for the admin patch: reads event, PR ticket, then evaluates.
 * `dependencies.scope` is the injected acceptance seam; production uses base-commit git reads.
 * @param {{cwd:string,env:NodeJS.ProcessEnv}} context @param {{scope?:any}} [dependencies] */
export async function scopeChecks(context, dependencies) {
  const { readFile } = await import("node:fs/promises");
  try {
    const { parseProofMetadata } = await import("./proof-gate.js");
    const pr = JSON.parse(await readFile(context.env.GITHUB_EVENT_PATH || "", "utf8")).pull_request;
    const { ticket } = parseProofMetadata(pr.body);
    const deps = dependencies?.scope ?? { load: baseScopeLoader(context), changes: gitScopeDiff(context) };
    return [await scopeCheck({ ticket, base: pr.base.sha, head: pr.head.sha }, deps)];
  } catch {
    return [{ name: "scope", status: "fail", message: "cannot determine PR ticket or SHAs for scope; failing closed" }];
  }
}
/** Best-effort evidence for the PR-open summary only (the gate recomputes from the trusted
 * base). Any failure yields null, rendered as "not evaluated".
 * @param {{cwd:string,env:NodeJS.ProcessEnv}} context @param {string} ticket @param {string} baseSha @param {string} headSha */
export async function localScopeCheck(context, ticket, baseSha, headSha) {
  try {
    const check = await scopeCheck({ ticket, base: baseSha, head: headSha }, { load: baseScopeLoader(context), changes: gitScopeDiff(context) });
    return check;
  } catch {
    return null;
  }
}
