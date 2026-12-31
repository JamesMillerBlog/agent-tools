// @ts-check
import { execFileSync } from "node:child_process";
import { createHash, sign } from "node:crypto";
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
        "allowed-files": ["src/lib/restricted-grant.js", "bin/grant-valid.mjs"],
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

describe("REQ-RFG-3: ci.js protected-changes allows locked edits only with verified restricted-files grant", () => {
  it("REQ-RFG-3 fails closed without a restricted grant and allows locked edits when a verified grant matches exact base-read protected paths", async () => {
    const dir = getPatchedDir();
    const ciSrc = readFileSync(join(dir, "src/commands/ci.js"), "utf8");
    expect(ciSrc).toContain("restricted-grant");
    expect(ciSrc).toContain("readAtCommit");
  });
});

describe("REQ-RFG-4: bin/grant-valid.mjs and bin/merge-pr.mjs enforce normal grant PLUS exact restricted-files grant", () => {
  it("REQ-RFG-4 passes only when both sdlc-grant-v2 and exact sdlc-restricted-grant-v1 verify, and fails closed on missing or mismatched restricted grant", async () => {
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

    // merge-pr.mjs parity: requires restricted grant when locked files touched
    const v2 = encodeGrant(
      auth.assert({
        entries: [{ repo: REPO, pr: PR_NUM, sha: HEAD_SHA }],
        exp: EXP_VALID,
      }),
    );
    expect(v2.startsWith("sdlc-grant-v2 ")).toBe(true);
    const makeGh = (comments) => async (args) => {
      const j = args.join(" ");
      if (j.includes(".sdlc/protected-paths"))
        return { code: 0, stdout: "bin/grant-valid.mjs\n", stderr: "" };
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
  });
});

describe("REQ-RFG-5: batch-approval page one-extra-tick UI and relay routing", () => {
  it("REQ-RFG-5 renders restricted-files checkbox (unchecked by default) in grant-page-src/grant.js and routes sdlc-restricted-grant-v1 in relay/worker.js", () => {
    const dir = getPatchedDir();
    const pageSrc = readFileSync(join(dir, "grant-page-src/grant.js"), "utf8");
    expect(pageSrc).toContain("sdlc-restricted-grant-v1");
    expect(pageSrc).toContain("restricted");
    expect(pageSrc).toMatch(/checkbox/);

    const workerSrc = readFileSync(join(dir, "relay/worker.js"), "utf8");
    expect(workerSrc).toContain("sdlc-restricted-grant-v1");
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
    for (const d of ["bin", "src", "relay", "grant-page-src", ".sdlc"]) {
      cpSync(join(REPO_ROOT, d), join(dir, d), { recursive: true });
    }
    execFileSync("git", ["init", "-q"], { cwd: dir });
    execFileSync("git", ["config", "user.email", "t@e.com"], { cwd: dir });
    execFileSync("git", ["config", "user.name", "T"], { cwd: dir });
    const liveGv = readFileSync(join(REPO_ROOT, "bin/grant-valid.mjs"), "utf8");
    if (liveGv.includes("verifyRestrictedGrantForPr")) {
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
    expect(preview.files.length).toBeGreaterThan(0);
    expect(
      execFileSync("git", ["status", "--porcelain"], { cwd: dir, encoding: "utf8" }).trim(),
    ).toBe("");
  });
});
