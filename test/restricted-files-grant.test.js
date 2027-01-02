// @ts-check
import { execFileSync } from "node:child_process";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { makeAuthenticator, b64u, sha256 } from "./fixtures/soft-authenticator.js";
import { encodeGrant } from "../src/lib/grant.js";
import { validateContract, LOCKED } from "../src/lib/contract-format.js";
import { scopeContract } from "../src/lib/proof-contract.js";

const REPO_ROOT = resolve(import.meta.dirname, "..");
// JAM-469 changed lines inside functions that the one-time switch-on patch added, so the patch no longer
// reverse-applies to the live files. To rebuild the pre-switch-on temp repo, first reverse this JAM-469 diff.
const JAM469_DIFF = [
  "diff --git a/bin/grant-valid.mjs b/bin/grant-valid.mjs",
  "index 8bd3d94..fdc8fc7 100644",
  "--- a/bin/grant-valid.mjs",
  "+++ b/bin/grant-valid.mjs",
  "@@ -4,7 +4,7 @@ import { extractRestrictedGrantLines, findChangedRestrictedFiles, verifyRestrict",
  " import { extractGrantLines } from '../src/lib/grant-comment.js';",
  " import { classifyEnrollment, CONTRACT_GATE_ENROLLED_CHECK, resolveTrustedTicket } from '../src/lib/contract-binding.js';",
  " import { approvedContractForTicket } from '../src/lib/contract-grant.js';",
  "-import { evaluateContractAsGrant, parseContractGateAnnotations } from '../src/lib/contract-as-grant.js';",
  "+import { evaluateContractAsGrant, hasRestrictedContractApproval, parseContractGateAnnotations } from '../src/lib/contract-as-grant.js';",
  " ",
  " export const CONTEXT = 'sdlc / grant-valid';",
  " export const HUMAN = 'JamesMillerBlog';",
  "@@ -382,7 +382,29 @@ export async function enforceRestrictedGrant(api, repo, root, pr, number, head,",
  "     now: typeof now === 'function' ? now() : now,",
  "     commentsTruncated,",
  "   });",
  "-  return verdict.ok ? { ok: true, restricted: verdict.restricted } : { ok: false, code: verdict.code, reason: verdict.reason };",
  "+  if (verdict.ok) return { ok: true, restricted: verdict.restricted };",
  "+  if (!['malformed', 'pr_state', 'fork_pr'].includes(verdict.code)) {",
  "+    const cgRes = await tryContractAsGrant(",
  "+      api,",
  "+      repo,",
  "+      root,",
  "+      pr,",
  "+      number,",
  "+      head,",
  "+      () => Promise.resolve(loaded),",
  "+      typeof now === 'function' ? now() : now,",
  "+    );",
  "+    if (",
  "+      cgRes.optedIn &&",
  "+      cgRes.valid &&",
  "+      cgRes.restrictedAuthorized === true &&",
  "+      Array.isArray(cgRes.restrictedFiles) &&",
  "+      restricted.every((r) => cgRes.restrictedFiles.includes(r.path))",
  "+    ) {",
  "+      return { ok: true, restricted, authorizedBy: 'contract', hash: cgRes.hash };",
  "+    }",
  "+  }",
  "+  return { ok: false, code: verdict.code, reason: verdict.reason };",
  " }",
  " ",
  " export async function listCheckRuns(api, root, sha, checkName, maxPages = MAX_CHECK_RUN_PAGES) {",
  "@@ -570,10 +592,12 @@ export async function tryContractAsGrant(api, repo, root, pr, number, head, getC",
  "   }",
  " ",
  "   // Strictly bind lookup to the hash validated by contract-gate-enrolled (CWE-863).",
  "+  const hasRestricted = Array.isArray(parsedOut.contract?.['restricted-files'])",
  "+    && parsedOut.contract['restricted-files'].length > 0;",
  "   const approval = approvedContractForTicket(",
  "     ledgerComments,",
  "     loaded.credential,",
  "-    { repo, ticket, hash: parsedOut.hash, requireMergeGrant: true, requireApprovePlans: false },",
  "+    { repo, ticket, hash: parsedOut.hash, requireMergeGrant: true, requireApprovePlans: hasRestricted },",
  "     nowMs,",
  "   );",
  "   if (!approval || approval.mergeGrant !== true) return { optedIn: false };",
  "@@ -614,9 +638,10 @@ export async function tryContractAsGrant(api, repo, root, pr, number, head, getC",
  "     filesTruncated,",
  "     contract: parsedOut.contract,",
  "     approval,",
  "-    ...(lockedPatterns ? { lockedPatterns } : {}),",
  "+    ...(lockedPatterns?.length ? { lockedPatterns } : {}),",
  "     contractGateResult: cg,",
  "     readFileAtHead,",
  "+    restrictedGrantVerified: hasRestricted && hasRestrictedContractApproval(approval),",
  "     now: nowMs,",
  "   });",
  "   const postEvalNowMs = nowMs + Math.max(0, Date.now() - entryWallMs);",
  "@@ -834,7 +859,9 @@ export async function checkPullRequest(api, repo, number, { mode = 'either', now",
  "       // merge path (checkContractGateEnrolledForMerge) keep enforcing",
  "       // contract-gate-enrolled for every enrolled PR, locked files or not.",
  "       const enrollment = classifyEnrollment(pr);",
  "-      const restrictedVerified = restricted?.ok === true && (restricted.restricted?.length ?? 0) > 0;",
  "+      const restrictedVerified = restricted?.ok === true",
  "+        && (restricted.restricted?.length ?? 0) > 0",
  "+        && restricted.authorizedBy !== 'contract';",
  "       if (enrollment.enrolled && !restrictedVerified) {",
  "         const cg = await checkContractGateEnrolled(api, root, head);",
  "         if (!cg.ok) {",
  "diff --git a/bin/merge-pr.mjs b/bin/merge-pr.mjs",
  "index f34487e..e1ead95 100644",
  "--- a/bin/merge-pr.mjs",
  "+++ b/bin/merge-pr.mjs",
  "@@ -13,7 +13,7 @@ import { readAppToken } from '../src/lib/github.js';",
  " import { extractGrantLines } from '../src/lib/grant-comment.js';",
  " import { classifyEnrollment, CONTRACT_GATE_ENROLLED_CHECK, resolveTrustedTicket } from '../src/lib/contract-binding.js';",
  " import { approvedContractForTicket } from '../src/lib/contract-grant.js';",
  "-import { evaluateContractAsGrant, parseContractGateAnnotations } from '../src/lib/contract-as-grant.js';",
  "+import { evaluateContractAsGrant, hasRestrictedContractApproval, parseContractGateAnnotations } from '../src/lib/contract-as-grant.js';",
  " import { extractRestrictedGrantLines, findChangedRestrictedFiles, verifyRestrictedGrant, MAX_GRANT_LINES_PER_COMMENT } from '../src/lib/restricted-grant.js';",
  " import {",
  "   orderCommentsWithPriority,",
  "@@ -289,6 +289,21 @@ export async function verifiedRestrictedGrantExists({ gh, repo, pr, head, now =",
  "       }",
  "     }",
  "   }",
  "+  const cgGrant = await verifiedContractGrantExists({",
  "+    gh,",
  "+    repo,",
  "+    pr,",
  "+    head,",
  "+    now: typeof now === 'function' ? now() : now,",
  "+  });",
  "+  if (",
  "+    cgGrant.ok === true &&",
  "+    cgGrant.restrictedAuthorized === true &&",
  "+    Array.isArray(cgGrant.restrictedFiles) &&",
  "+    restricted.every((r) => cgGrant.restrictedFiles.includes(r.path))",
  "+  ) {",
  "+    return { ok: true, code: 'valid', authorizedBy: 'contract', hash: cgGrant.hash, restricted };",
  "+  }",
  "   return {",
  "     ok: false,",
  "     code: 'restricted_grant_missing',",
  "@@ -400,10 +415,12 @@ export async function verifiedContractGrantExists({ gh, repo, pr, head, now = Da",
  "   if (!parsedOut.ok) return { ok: false, optedIn: Boolean(anyOpted), why: parsedOut.reason, code: parsedOut.code };",
  " ",
  "   // Strictly bind lookup to gate-validated contract hash (CWE-863).",
  "+  const hasRestricted = Array.isArray(parsedOut.contract?.['restricted-files'])",
  "+    && parsedOut.contract['restricted-files'].length > 0;",
  "   const approval = approvedContractForTicket(",
  "     ledgerComments,",
  "     credential,",
  "-    { repo, ticket, hash: parsedOut.hash, requireMergeGrant: true, requireApprovePlans: false },",
  "+    { repo, ticket, hash: parsedOut.hash, requireMergeGrant: true, requireApprovePlans: hasRestricted },",
  "     nowMs,",
  "   );",
  "   if (!approval || approval.mergeGrant !== true) {",
  "@@ -451,9 +468,10 @@ export async function verifiedContractGrantExists({ gh, repo, pr, head, now = Da",
  "     filesTruncated,",
  "     contract: parsedOut.contract,",
  "     approval,",
  "-    ...(lockedPatterns ? { lockedPatterns } : {}),",
  "+    ...(lockedPatterns?.length ? { lockedPatterns } : {}),",
  "     contractGateResult: cg,",
  "     readFileAtHead,",
  "+    restrictedGrantVerified: hasRestricted && hasRestrictedContractApproval(approval),",
  "     now: nowMs,",
  "   });",
  "   const postEvalNowMs = nowMs + Math.max(0, Date.now() - entryWallMs);",
  "diff --git a/src/lib/contract-as-grant.js b/src/lib/contract-as-grant.js",
  "index 7a9254b..9c5b528 100644",
  "--- a/src/lib/contract-as-grant.js",
  "+++ b/src/lib/contract-as-grant.js",
  "@@ -437,6 +437,14 @@ export function checkNoLockedPaths(",
  "   return { ok: true };",
  " }",
  " ",
  "+export function hasRestrictedContractApproval(approval) {",
  "+  if (!approval || approval.mergeGrant !== true) return false;",
  "+  if (approval.permissions !== undefined) {",
  "+    return approval.permissions?.approvePlans === true && approval.permissions?.mergeWhenReady === true;",
  "+  }",
  "+  return true;",
  "+}",
  "+",
  " export async function evaluateContractAsGrant({",
  "   pr,",
  "   headCommitMessage,",
  "@@ -535,11 +543,18 @@ export async function evaluateContractAsGrant({",
  "     };",
  "   }",
  " ",
  "+  const contractRestrictedFiles = Array.isArray(contract?.['restricted-files'])",
  "+    ? contract['restricted-files']",
  "+    : [];",
  "+  const effectiveRestrictedGrantVerified =",
  "+    restrictedGrantVerified === true &&",
  "+    hasRestrictedContractApproval(approval) &&",
  "+    contractRestrictedFiles.length > 0 &&",
  "+    contractRestrictedFiles.every((p) => contract['allowed-files'].includes(p));",
  "+",
  "   const lockCheck = checkNoLockedPaths(files, lockedPatterns, {",
  "-    restrictedGrantVerified: restrictedGrantVerified === true,",
  "-    restrictedFiles: Array.isArray(contract?.['restricted-files'])",
  "-      ? contract['restricted-files']",
  "-      : [],",
  "+    restrictedGrantVerified: effectiveRestrictedGrantVerified,",
  "+    restrictedFiles: contractRestrictedFiles,",
  "   });",
  "   if (!lockCheck.ok) {",
  "     return {",
  "@@ -582,6 +597,8 @@ export async function evaluateContractAsGrant({",
  "     grantExp: approval.exp,",
  "     ticket,",
  "     hash: approval.hash,",
  "+    restrictedFiles: contractRestrictedFiles,",
  "+    restrictedAuthorized: effectiveRestrictedGrantVerified,",
  "     reason: `Contract-as-grant verified for ${ticket} (${approval.hash.slice(0, 8)}), expires ${approval.exp}.`,",
  "   };",
  " }"
].join("\n") + "\n";

const SWITCH_ON_PATCH = join(
  REPO_ROOT,
  "patches/restricted-files-grant/switch-on.patch",
);
const REPO = "JamesMillerBlog/agent-tools";
const PR_NUM = 188;
const HEAD_SHA = "a".repeat(40);
const OTHER_HEAD = "b".repeat(40);
const BLOB_A = "1".repeat(40);
const BLOB_B = "2".repeat(40);
const BLOB_TAMPERED = "9".repeat(40);
const NOW = Date.parse("2026-12-28T12:00:00.000Z");
const EXP_VALID = "2026-12-29T10:00:00.000Z";
const EXP_EXPIRED = "2026-12-28T11:59:59.000Z";

const cleanups = [];
let patchedDirCache = null;

afterAll(() => {
  for (const dir of cleanups) rmSync(dir, { recursive: true, force: true });
});

function getPatchedDir() {
  if (patchedDirCache) return patchedDirCache;
  const liveGv = readFileSync(join(REPO_ROOT, "bin/grant-valid.mjs"), "utf8");
  if (liveGv.includes("verifyRestrictedGrantForPr")) {
    patchedDirCache = REPO_ROOT;
    return patchedDirCache;
  }
  if (!existsSync(SWITCH_ON_PATCH)) {
    throw new Error(`Missing required switch-on patch: ${SWITCH_ON_PATCH}`);
  }
  const dir = mkdtempSync(join(tmpdir(), "rfg-"));
  cleanups.push(dir);
  for (const d of [
    "bin",
    "src",
    "rules",
    "relay",
    "grant-page-src",
    ".github",
    ".sdlc",
    "patches/proofs-activation-v3",
    "scripts",
    "test",
  ]) {
    if (existsSync(join(REPO_ROOT, d))) {
      cpSync(join(REPO_ROOT, d), join(dir, d), { recursive: true });
    }
  }
  writeFileSync(join(dir, "package.json"), JSON.stringify({ type: "module" }));
  execFileSync("git", ["init", "-q"], { cwd: dir });
  execFileSync("git", ["apply", "--check", SWITCH_ON_PATCH], { cwd: dir });
  execFileSync("git", ["apply", SWITCH_ON_PATCH], { cwd: dir });
  patchedDirCache = dir;
  return patchedDirCache;
}

function signRestricted(mod, auth, {
  repo = REPO,
  pr = PR_NUM,
  head = HEAD_SHA,
  files = [{ path: "bin/grant-valid.mjs", sha: BLOB_A, status: "modified" }],
  exp = EXP_VALID,
} = {}) {
  const base = { kind: "restricted-files", repo, pr, head, files, exp };
  const challenge = mod.restrictedGrantChallenge(base);
  const authData = Buffer.concat([
    sha256(auth.credential.rpId),
    Buffer.from([0x05]),
    Buffer.alloc(4),
  ]);
  const cd = Buffer.from(
    JSON.stringify({
      type: "webauthn.get",
      challenge,
      origin: auth.credential.origin,
    }),
    "utf8",
  );
  const signature = sign(
    "sha256",
    Buffer.concat([authData, sha256(cd)]),
    auth.privateKey,
  );
  const grant = {
    ...base,
    credId: auth.credential.credentialId,
    authenticatorData: b64u(authData),
    clientDataJSON: b64u(cd),
    signature: b64u(signature),
  };
  return { grant, line: mod.encodeRestrictedGrant(grant) };
}

describe("REQ-RFG-1: versioned content-hash-bound sdlc-restricted-grant-v1 verification", () => {
  it("REQ-RFG-1 accepts exact locked files and blob SHAs and fails closed on wrong hash, added file, expired, wrong head/PR, or bad signature", async () => {
    const mod = await import("../src/lib/restricted-grant.js");
    const auth = makeAuthenticator();
    const files = [
      { path: "bin/grant-valid.mjs", sha: BLOB_A, status: "modified" },
      { path: "src/commands/ci.js", sha: BLOB_B, status: "modified" },
    ];
    const signed = signRestricted(mod, auth, { files });

    const ok = mod.verifyRestrictedGrant({
      input: signed.line,
      credential: auth.credential,
      expected: { repo: REPO, pr: PR_NUM, head: HEAD_SHA, files },
      now: NOW,
    });
    expect(ok.valid).toBe(true);

    // Wrong blob SHA after signing -> voids grant
    const wrongHash = mod.verifyRestrictedGrant({
      input: signed.line,
      credential: auth.credential,
      expected: {
        repo: REPO,
        pr: PR_NUM,
        head: HEAD_SHA,
        files: [
          { path: "bin/grant-valid.mjs", sha: BLOB_TAMPERED, status: "modified" },
          { path: "src/commands/ci.js", sha: BLOB_B, status: "modified" },
        ],
      },
      now: NOW,
    });
    expect(wrongHash.valid).toBe(false);

    // Extra locked file added after signing -> voids grant
    const extraFile = mod.verifyRestrictedGrant({
      input: signed.line,
      credential: auth.credential,
      expected: {
        repo: REPO,
        pr: PR_NUM,
        head: HEAD_SHA,
        files: [
          ...files,
          { path: "bin/merge-pr.mjs", sha: BLOB_A, status: "modified" },
        ],
      },
      now: NOW,
    });
    expect(extraFile.valid).toBe(false);

    // Wrong head SHA -> voids grant
    const wrongHead = mod.verifyRestrictedGrant({
      input: signed.line,
      credential: auth.credential,
      expected: { repo: REPO, pr: PR_NUM, head: OTHER_HEAD, files },
      now: NOW,
    });
    expect(wrongHead.valid).toBe(false);

    // Expired -> voids grant
    const expired = signRestricted(mod, auth, { files, exp: EXP_EXPIRED });
    const expRes = mod.verifyRestrictedGrant({
      input: expired.line,
      credential: auth.credential,
      expected: { repo: REPO, pr: PR_NUM, head: HEAD_SHA, files },
      now: NOW,
    });
    expect(expRes.valid).toBe(false);
  });
});

describe("REQ-RFG-2: single-source locked-path matching and explicit restricted files in contract schema", () => {
  it("REQ-RFG-2 reuses protected.js matching, allows explicit locked files when restricted, refuses globs over locked trees, and still blocks plannerTests overlap", async () => {
    const mod = await import("../src/lib/restricted-grant.js");
    const lockedGlobs = readFileSync(
      join(REPO_ROOT, ".sdlc/protected-paths"),
      "utf8",
    )
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith("#"));

    const prFiles = [
      { filename: "src/lib/feature.js", sha: BLOB_A, status: "modified" },
      { filename: "bin/grant-valid.mjs", sha: BLOB_B, status: "modified" },
    ];
    const restricted = mod.findChangedRestrictedFiles(prFiles, lockedGlobs);
    expect(restricted).toEqual([
      { path: "bin/grant-valid.mjs", sha: BLOB_B, status: "modified" },
    ]);

    // Explicit locked file allowed when marked restricted-files
    const ptSha = createHash("sha256").update("test").digest("hex");
    const valid = validateContract(
      "JAM-428",
      {
        v: 1,
        requirements: [
          { id: "REQ-RFG-1", claim: "valid claim", check: ["node", "-e", "0"] },
        ],
        "allowed-files": ["src/lib/feature.js", "bin/grant-valid.mjs"],
        "restricted-files": ["bin/grant-valid.mjs"],
        plannerTests: [{ path: "test/restricted-files-grant.test.js", sha256: ptSha }],
      },
      LOCKED,
    );
    expect(valid["restricted-files"]).toEqual(["bin/grant-valid.mjs"]);

    // Globs over locked trees MUST still be refused
    expect(() =>
      validateContract(
        "JAM-428",
        {
          v: 1,
          requirements: [
            { id: "REQ-RFG-1", claim: "bad glob", check: ["node", "-e", "0"] },
          ],
          "allowed-files": ["bin/**"],
          "restricted-files": ["bin/**"],
        },
        LOCKED,
      ),
    ).toThrow();

    // Planner test overlap MUST still be refused even when restricted-files is set
    expect(() =>
      validateContract(
        "JAM-428",
        {
          v: 1,
          requirements: [
            { id: "REQ-RFG-1", claim: "overlap", check: ["node", "-e", "0"] },
          ],
          "allowed-files": ["test/restricted-files-grant.test.js"],
          "restricted-files": ["bin/grant-valid.mjs"],
          plannerTests: [{ path: "test/restricted-files-grant.test.js", sha256: ptSha }],
        },
        LOCKED,
      ),
    ).toThrow(/planner tests/);
  });
});

describe("REQ-RFG-3: ci.js protected-changes and gate.yml token wiring for restricted-files grants", () => {
  it("REQ-RFG-3 fails closed without a restricted grant, passes workflow token in gate.yml, and strips tokens from test child processes", async () => {
    const dir = getPatchedDir();
    const ciSrc = readFileSync(join(dir, "src/commands/ci.js"), "utf8");
    expect(ciSrc).toContain("restricted-grant");
    expect(ciSrc).toContain("readAtCommit");
    expect(ciSrc).toContain("GITHUB_TOKEN");
    expect(ciSrc).toContain("GH_TOKEN");

    const gateYml = readFileSync(join(dir, ".github/workflows/gate.yml"), "utf8");
    const runGateSection = gateYml.slice(gateYml.indexOf("Run S0 gate"));
    expect(runGateSection).toMatch(/GITHUB_TOKEN:\s*\$\{\{\s*github\.token\s*\}\}/);
  });
});

describe("REQ-RFG-4: bin/grant-valid.mjs, bin/merge-pr.mjs, and workflows enforce normal grant PLUS exact restricted-files grant", () => {
  it("REQ-RFG-4 passes only when both sdlc-grant-v2 and exact sdlc-restricted-grant-v1 verify, fails closed on null fork or empty protected-paths, and wires self-gate.yml and grant-valid.yml", async () => {
    const dir = getPatchedDir();
    const mod = await import("../src/lib/restricted-grant.js");
    const gv = await import(pathToFileURL(join(dir, "bin/grant-valid.mjs")).href);
    const mp = await import(pathToFileURL(join(dir, "bin/merge-pr.mjs")).href);
    expect(typeof gv.verifyRestrictedGrantForPr).toBe("function");
    expect(typeof mp.verifiedRestrictedGrantExists).toBe("function");

    const auth = makeAuthenticator();
    const lockedFiles = [
      { filename: "bin/grant-valid.mjs", sha: BLOB_A, status: "modified" },
    ];
    const restrictedSigned = signRestricted(mod, auth, {
      files: [{ path: "bin/grant-valid.mjs", sha: BLOB_A, status: "modified" }],
    });
    const pr = {
      number: PR_NUM,
      state: "open",
      changed_files: 1,
      base: { ref: "main", repo: { full_name: REPO } },
      head: { sha: HEAD_SHA, repo: { full_name: REPO } },
      user: { login: "agent-sdlc-tools[bot]", type: "Bot" },
    };

    // Missing restricted grant -> fail closed
    const missing = gv.verifyRestrictedGrantForPr({
      pr,
      repo: REPO,
      head: HEAD_SHA,
      files: lockedFiles,
      protectedGlobs: ["bin/grant-valid.mjs"],
      comments: [],
      credential: auth.credential,
      now: NOW,
    });
    expect(missing.ok).toBe(false);
    expect(missing.code).toBe("restricted_grant_missing");

    // Valid restricted grant -> pass
    const ok = gv.verifyRestrictedGrantForPr({
      pr,
      repo: REPO,
      head: HEAD_SHA,
      files: lockedFiles,
      protectedGlobs: ["bin/grant-valid.mjs"],
      comments: [{ id: 1, body: `<!-- ${restrictedSigned.line} -->` }],
      credential: auth.credential,
      now: NOW,
    });
    expect(ok.ok).toBe(true);

    // Tampered blob SHA -> fail closed
    const tampered = gv.verifyRestrictedGrantForPr({
      pr,
      repo: REPO,
      head: HEAD_SHA,
      files: [{ filename: "bin/grant-valid.mjs", sha: BLOB_TAMPERED, status: "modified" }],
      protectedGlobs: ["bin/grant-valid.mjs"],
      comments: [{ id: 1, body: `<!-- ${restrictedSigned.line} -->` }],
      credential: auth.credential,
      now: NOW,
    });
    expect(tampered.ok).toBe(false);

    // Fork PR -> fail closed even with grant
    const fork = gv.verifyRestrictedGrantForPr({
      pr: { ...pr, head: { sha: HEAD_SHA, repo: { full_name: "attacker/fork" } } },
      repo: REPO,
      head: HEAD_SHA,
      files: lockedFiles,
      protectedGlobs: ["bin/grant-valid.mjs"],
      comments: [{ id: 1, body: `<!-- ${restrictedSigned.line} -->` }],
      credential: auth.credential,
      now: NOW,
    });
    expect(fork.ok).toBe(false);

    // Deleted fork (head.repo === null) -> MUST fail closed
    const nullFork = gv.verifyRestrictedGrantForPr({
      pr: { ...pr, head: { sha: HEAD_SHA, repo: null } },
      repo: REPO,
      head: HEAD_SHA,
      files: lockedFiles,
      protectedGlobs: ["bin/grant-valid.mjs"],
      comments: [{ id: 1, body: `<!-- ${restrictedSigned.line} -->` }],
      credential: auth.credential,
      now: NOW,
    });
    expect(nullFork.ok).toBe(false);

    // checkPullRequest with locked file + credentialLoader(api, repo) must not throw and must enforce restricted grant
    const v2 = encodeGrant(
      auth.assert({
        entries: [{ repo: REPO, pr: PR_NUM, sha: HEAD_SHA }],
        exp: EXP_VALID,
      }),
    );
    expect(v2.startsWith("sdlc-grant-v2 ")).toBe(true);
    const makeApi = (comments) => async (path, method = "GET") => {
      if (method === "POST" && path.endsWith("/check-runs")) return { id: 999 };
      if (path === `/repos/${REPO}`) return { default_branch: "main" };
      if (path === `/repos/${REPO}/pulls/${PR_NUM}`) return pr;
      if (path.startsWith(`/repos/${REPO}/pulls?state=open`)) return [pr];
      if (path.includes(`/commits/${HEAD_SHA}/check-runs`)) return { check_runs: [] };
      if (path.includes(`/pulls/${PR_NUM}/reviews`)) return [];
      if (path.includes(`/pulls/${PR_NUM}/files`)) return lockedFiles;
      if (path.includes(`/issues/${PR_NUM}/comments`)) return comments;
      if (path.includes(".sdlc/protected-paths")) {
        return { encoding: "base64", content: Buffer.from("bin/grant-valid.mjs\n").toString("base64") };
      }
      throw new Error(`unexpected API call: ${method} ${path}`);
    };
    const strictLoader = async (apiArg, repoArg) => {
      if (typeof apiArg !== "function" || repoArg !== REPO) {
        throw new TypeError("credentialLoader must be called with (api, repo)");
      }
      return { credential: auth.credential };
    };
    const cprMissing = await gv.checkPullRequest(makeApi([{ id: 1, body: `<!-- ${v2} -->` }]), REPO, PR_NUM, {
      mode: "passkey",
      now: () => NOW,
      credentialLoader: strictLoader,
    });
    expect(cprMissing.valid).toBe(false);
    const cprOk = await gv.checkPullRequest(
      makeApi([
        { id: 1, body: `<!-- ${v2} -->` },
        { id: 2, body: `<!-- ${restrictedSigned.line} -->` },
      ]),
      REPO,
      PR_NUM,
      { mode: "passkey", now: () => NOW, credentialLoader: strictLoader },
    );
    expect(cprOk.valid).toBe(true);

    // merge-pr.mjs parity: requires restricted grant when locked files touched, fails closed on null fork or empty protected-paths
    const makeGh = (comments, protectedContent = "bin/grant-valid.mjs\n") => async (args) => {
      const j = args.join(" ");
      if (j.includes(".sdlc/protected-paths"))
        return { code: 0, stdout: protectedContent, stderr: "" };
      if (j.includes("rules/grant-credential.json"))
        return { code: 0, stdout: JSON.stringify(auth.credential), stderr: "" };
      if (j.includes(`pulls/${PR_NUM}/files`))
        return { code: 0, stdout: JSON.stringify(lockedFiles), stderr: "" };
      if (j.includes(`issues/${PR_NUM}/comments`))
        return { code: 0, stdout: JSON.stringify(comments), stderr: "" };
      return { code: 1, stdout: "", stderr: "not found" };
    };
    const mpFail = await mp.verifiedRestrictedGrantExists({
      gh: makeGh([{ id: 1, body: `<!-- ${v2} -->` }]),
      repo: REPO,
      pr: { number: PR_NUM, changedFiles: 1, headRepository: { nameWithOwner: REPO }, baseRepository: { nameWithOwner: REPO } },
      head: HEAD_SHA,
      now: NOW,
    });
    expect(mpFail.ok).toBe(false);

    const mpNullFork = await mp.verifiedRestrictedGrantExists({
      gh: makeGh([
        { id: 1, body: `<!-- ${v2} -->` },
        { id: 2, body: `<!-- ${restrictedSigned.line} -->` },
      ]),
      repo: REPO,
      pr: { number: PR_NUM, changedFiles: 1, headRepository: null, baseRepository: { nameWithOwner: REPO } },
      head: HEAD_SHA,
      now: NOW,
    });
    expect(mpNullFork.ok).toBe(false);

    const mpEmptyProtected = await mp.verifiedRestrictedGrantExists({
      gh: makeGh([], "# empty\n"),
      repo: REPO,
      pr: { number: PR_NUM, changedFiles: 1, headRepository: { nameWithOwner: REPO }, baseRepository: { nameWithOwner: REPO } },
      head: HEAD_SHA,
      now: NOW,
    });
    expect(mpEmptyProtected.ok).toBe(false);

    const mpOk = await mp.verifiedRestrictedGrantExists({
      gh: makeGh([
        { id: 1, body: `<!-- ${v2} -->` },
        { id: 2, body: `<!-- ${restrictedSigned.line} -->` },
      ]),
      repo: REPO,
      pr: { number: PR_NUM, changedFiles: 1, headRepository: { nameWithOwner: REPO }, baseRepository: { nameWithOwner: REPO } },
      head: HEAD_SHA,
      now: NOW,
    });
    expect(mpOk.ok).toBe(true);

    // Locked workflows: self-gate.yml native grant-valid enforces restricted grant; grant-valid.yml reruns sdlc / gate on restricted grant
    const selfGateYml = readFileSync(join(dir, ".github/workflows/self-gate.yml"), "utf8");
    expect(selfGateYml).toMatch(/verifyRestrictedGrantForPr|enforceRestrictedGrant/);
    const grantValidYml = readFileSync(join(dir, ".github/workflows/grant-valid.yml"), "utf8");
    expect(grantValidYml).toContain("sdlc-restricted-grant-v1");
    expect(grantValidYml).toContain("sdlc / gate");
  });
});

describe("REQ-RFG-5: batch-approval page one-extra-tick UI, private-page proxy, and relay routing", () => {
  it("REQ-RFG-5 renders restricted-files checkbox in grant.js, proxies files and protected-paths in private-page.mjs, and relays sdlc-restricted-grant-v1 without runtime errors", async () => {
    const dir = getPatchedDir();
    const mod = await import("../src/lib/restricted-grant.js");
    const pageSrc = readFileSync(join(dir, "grant-page-src/grant.js"), "utf8");
    expect(pageSrc).toContain("sdlc-restricted-grant-v1");
    expect(pageSrc).toContain("restricted");
    expect(pageSrc).toMatch(/checkbox/);

    // Relay runtime verification (catches missing extractRestrictedGrantLines import & null-fork fail-open)
    const worker = await import(pathToFileURL(join(dir, "relay/worker.js")).href);
    expect(typeof worker.relayRestrictedGrant).toBe("function");
    const auth = makeAuthenticator();
    const { privateKey: appKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const appPem = appKey.export({ type: "pkcs8", format: "pem" }).toString();
    const signed = signRestricted(mod, auth, {
      files: [{ path: "bin/grant-valid.mjs", sha: BLOB_A, status: "modified" }],
    });
    const env = {
      APP_ID: "12345",
      RELAY_APP_PRIVATE_KEY: appPem,
      INSTALLATIONS_JSON: JSON.stringify({ [REPO]: 42 }),
    };
    const postedBodies = [];
    const makeRelayGh = (prObj, existingComments) => async (url, init = {}) => {
      if (url.includes("/access_tokens")) {
        return { res: new Response(JSON.stringify({ token: "inst-tok" }), { status: 201 }) };
      }
      if (url.endsWith(`/pulls/${PR_NUM}`)) {
        return { res: new Response(JSON.stringify(prObj), { status: 200 }) };
      }
      if (url.includes(`/issues/${PR_NUM}/comments`) && init.method === "POST") {
        postedBodies.push(JSON.parse(init.body).body);
        return { res: new Response(JSON.stringify({ id: 555 }), { status: 201 }) };
      }
      if (url.includes(`/issues/${PR_NUM}/comments`)) {
        return { res: new Response(JSON.stringify(existingComments), { status: 200 }) };
      }
      return { res: new Response("{}", { status: 404 }) };
    };

    // Deleted fork (head.repo: null) -> MUST refuse
    const nullForkRes = await worker.relayRestrictedGrant({
      line: signed.line,
      credential: auth.credential,
      gh: makeRelayGh({ state: "open", head: { sha: HEAD_SHA, repo: null }, base: { repo: { full_name: REPO } } }, []),
      env,
      nowMs: NOW,
    });
    expect(nullForkRes.ok).toBe(false);

    // Valid same-repo PR with an existing comment -> MUST NOT throw ReferenceError and MUST post
    const postRes = await worker.relayRestrictedGrant({
      line: signed.line,
      credential: auth.credential,
      gh: makeRelayGh(
        { state: "open", head: { sha: HEAD_SHA, repo: { full_name: REPO } }, base: { repo: { full_name: REPO } } },
        [{ id: 1, body: "Normal merge grant comment" }],
      ),
      env,
      nowMs: NOW,
    });
    expect(postRes.ok).toBe(true);
    expect(postRes.status).toBe("posted");
    expect(postedBodies.length).toBe(1);

    // Retry when already posted -> MUST skip idempotently
    const skipRes = await worker.relayRestrictedGrant({
      line: signed.line,
      credential: auth.credential,
      gh: makeRelayGh(
        { state: "open", head: { sha: HEAD_SHA, repo: { full_name: REPO } }, base: { repo: { full_name: REPO } } },
        [{ id: 555, body: postedBodies[0] }],
      ),
      env,
      nowMs: NOW,
    });
    expect(skipRes.ok).toBe(true);
    expect(skipRes.status).toBe("skipped");

    // Private-page proxy must serve /pulls/{n}/files and /contents/.sdlc/protected-paths?ref=main
    const pp = await import(pathToFileURL(join(dir, "relay/private-page.mjs")).href);
    pp.resetApiLimits();
    const fakeFetch = async (url) => {
      if (url.includes(`/pulls/${PR_NUM}/files`)) {
        return new Response(
          JSON.stringify([{ filename: "bin/grant-valid.mjs", status: "modified", sha: BLOB_A, additions: 3, deletions: 1, patch: "secret-diff" }]),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/contents/.sdlc/protected-paths?ref=main")) {
        return new Response(
          JSON.stringify({ encoding: "base64", content: Buffer.from("bin/grant-valid.mjs\n").toString("base64"), download_url: "https://example.com" }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("not found", { status: 404 });
    };
    const filesResp = await pp.serveRequest(
      new Request(`https://grant.jamesmiller.blog/api/github/repos/${REPO}/pulls/${PR_NUM}/files?per_page=100&page=1`),
      {},
      { fetch: fakeFetch, githubToken: async () => "tok" },
    );
    expect(filesResp.status).toBe(200);
    const filesJson = await filesResp.json();
    expect(filesJson[0].filename).toBe("bin/grant-valid.mjs");
    expect(filesJson[0].sha).toBe(BLOB_A);
    expect(filesJson[0].patch).toBeUndefined();

    const ppResp = await pp.serveRequest(
      new Request(`https://grant.jamesmiller.blog/api/github/repos/${REPO}/contents/.sdlc/protected-paths?ref=main`),
      {},
      { fetch: fakeFetch, githubToken: async () => "tok" },
    );
    expect(ppResp.status).toBe(200);
    const ppJson = await ppResp.json();
    expect(ppJson.encoding).toBe("base64");
    expect(typeof ppJson.content).toBe("string");
  });
});

describe("REQ-RFG-6: Rule 1 (contained-only) and Rule 4 (planner-test immutability & main-version gate) remain intact", () => {
  it("REQ-RFG-6 keeps planner test edits blocked in scopeContract and confirms workflows run main/pinned image without PR checkout", () => {
    const ptSha = createHash("sha256").update("planner-test").digest("hex");
    const contract = {
      "allowed-files": ["src/lib/restricted-grant.js", "bin/grant-valid.mjs"],
      "restricted-files": ["bin/grant-valid.mjs"],
      plannerTests: [{ path: "test/restricted-files-grant.test.js", sha256: ptSha }],
    };
    const scopeRes = scopeContract(
      contract,
      [{ filename: "test/restricted-files-grant.test.js", status: "modified" }],
      { verifiedPlannerTests: ["test/restricted-files-grant.test.js"] },
    );
    expect(scopeRes.status).toBe("fail");

    const selfGate = readFileSync(
      join(REPO_ROOT, ".github/workflows/self-gate.yml"),
      "utf8",
    );
    expect(selfGate).toContain("ghcr.io/jamesmillerblog/agent-tools/sdlc@sha256:");
    const pushSh = readFileSync(
      join(REPO_ROOT, "bin/push-from-container.sh"),
      "utf8",
    );
    expect(pushSh).toContain("push-from-container.js");
  });
});

describe("REQ-RFG-7: prepared one-time switch-on command for James (read-only preview, hash verification, drift refusal)", () => {
  it("REQ-RFG-7 previews cleanly without modifying files, refuses on hash drift or container env, and never invokes git push or admin bypass", async () => {
    const scriptPath = join(REPO_ROOT, "scripts/switch-on-restricted-grant.mjs");
    expect(existsSync(scriptPath)).toBe(true);
    const scriptSrc = readFileSync(scriptPath, "utf8");
    expect(scriptSrc).not.toMatch(/git\s+push|--admin|--bypass|--force/);

    const mod = await import(pathToFileURL(scriptPath).href);
    expect(typeof mod.runSwitchOn).toBe("function");

    // Refuses inside a container
    const inContainer = await mod.runSwitchOn({
      cwd: REPO_ROOT,
      patchPath: SWITCH_ON_PATCH,
      apply: true,
      insideContainer: true,
    });
    expect(inContainer.ok).toBe(false);
    expect(inContainer.code).toBe("CONTAINER_REFUSED");

    // Refuses on patch SHA-256 drift
    const drift = await mod.runSwitchOn({
      cwd: REPO_ROOT,
      patchPath: SWITCH_ON_PATCH,
      expectedSha256: "0".repeat(64),
      apply: false,
      insideContainer: false,
    });
    expect(drift.ok).toBe(false);
    expect(drift.code).toBe("HASH_MISMATCH");

    // Read-only preview on a clean pre-switch-on temp repo succeeds without modifying working tree
    const dir = mkdtempSync(join(tmpdir(), "rfg-switch-"));
    cleanups.push(dir);
    for (const d of ["bin", "src", "relay", "grant-page-src", ".github", ".sdlc"]) {
      cpSync(join(REPO_ROOT, d), join(dir, d), { recursive: true });
    }
    execFileSync("git", ["init", "-q"], { cwd: dir });
    execFileSync("git", ["config", "user.email", "t@e.com"], { cwd: dir });
    execFileSync("git", ["config", "user.name", "T"], { cwd: dir });
    const liveGv = readFileSync(join(REPO_ROOT, "bin/grant-valid.mjs"), "utf8");
    if (liveGv.includes("verifyRestrictedGrantForPr")) {
      if (liveGv.includes("hasRestrictedContractApproval")) {
        const jam469Patch = join(dir, ".jam469.diff");
        writeFileSync(jam469Patch, JAM469_DIFF);
        execFileSync("git", ["apply", "--reverse", jam469Patch], { cwd: dir });
        rmSync(jam469Patch);
      }
      execFileSync("git", ["apply", "--reverse", SWITCH_ON_PATCH], { cwd: dir });
    }
    execFileSync("git", ["add", "-A"], { cwd: dir });
    execFileSync("git", ["commit", "-q", "-m", "base"], { cwd: dir });

    const patchSha = createHash("sha256")
      .update(readFileSync(SWITCH_ON_PATCH))
      .digest("hex");
    const preview = await mod.runSwitchOn({
      cwd: dir,
      patchPath: SWITCH_ON_PATCH,
      expectedSha256: patchSha,
      apply: false,
      insideContainer: false,
    });
    expect(preview.ok).toBe(true);
    expect(preview.applied).toBe(false);
    expect(preview.files).toEqual(
      expect.arrayContaining([
        ".github/workflows/gate.yml",
        ".github/workflows/grant-valid.yml",
        ".github/workflows/self-gate.yml",
        "bin/grant-valid.mjs",
        "bin/merge-pr.mjs",
        "grant-page-src/grant.js",
        "relay/private-page.mjs",
        "relay/worker.js",
        "src/commands/ci.js",
      ]),
    );
    expect(
      execFileSync("git", ["status", "--porcelain"], { cwd: dir, encoding: "utf8" }).trim(),
    ).toBe("");
  });
});
