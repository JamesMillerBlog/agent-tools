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
    const JAM469_DIFF = "diff --git a/bin/grant-valid.mjs b/bin/grant-valid.mjs\nindex 8bd3d94..f8ddde8 100644\n--- a/bin/grant-valid.mjs\n+++ b/bin/grant-valid.mjs\n@@ -4,7 +4,7 @@ import { extractRestrictedGrantLines, findChangedRestrictedFiles, verifyRestrict\n import { extractGrantLines } from '../src/lib/grant-comment.js';\n import { classifyEnrollment, CONTRACT_GATE_ENROLLED_CHECK, resolveTrustedTicket } from '../src/lib/contract-binding.js';\n import { approvedContractForTicket } from '../src/lib/contract-grant.js';\n-import { evaluateContractAsGrant, parseContractGateAnnotations } from '../src/lib/contract-as-grant.js';\n+import { evaluateContractAsGrant, hasRestrictedContractApproval, parseContractGateAnnotations, verifyContractGateCheckRunProvenance } from '../src/lib/contract-as-grant.js';\n \n export const CONTEXT = 'sdlc / grant-valid';\n export const HUMAN = 'JamesMillerBlog';\n@@ -382,7 +382,29 @@ export async function enforceRestrictedGrant(api, repo, root, pr, number, head,\n     now: typeof now === 'function' ? now() : now,\n     commentsTruncated,\n   });\n-  return verdict.ok ? { ok: true, restricted: verdict.restricted } : { ok: false, code: verdict.code, reason: verdict.reason };\n+  if (verdict.ok) return { ok: true, restricted: verdict.restricted };\n+  if (!['malformed', 'pr_state', 'fork_pr'].includes(verdict.code)) {\n+    const cgRes = await tryContractAsGrant(\n+      api,\n+      repo,\n+      root,\n+      pr,\n+      number,\n+      head,\n+      () => Promise.resolve(loaded),\n+      typeof now === 'function' ? now() : now,\n+    );\n+    if (\n+      cgRes.optedIn &&\n+      cgRes.valid &&\n+      cgRes.restrictedAuthorized === true &&\n+      Array.isArray(cgRes.restrictedFiles) &&\n+      restricted.every((r) => cgRes.restrictedFiles.includes(r.path))\n+    ) {\n+      return { ok: true, restricted, authorizedBy: 'contract', hash: cgRes.hash };\n+    }\n+  }\n+  return { ok: false, code: verdict.code, reason: verdict.reason };\n }\n \n export async function listCheckRuns(api, root, sha, checkName, maxPages = MAX_CHECK_RUN_PAGES) {\n@@ -434,7 +456,7 @@ export async function checkContractGateEnrolled(api, root, head) {\n     const state = newest.status === 'completed' ? newest.conclusion : newest.status;\n     return { ok: false, reason: `Newest ${CONTRACT_GATE_ENROLLED_CHECK} run for ${head.slice(0, 7)} is ${state}, not success` };\n   }\n-  return { ok: true, runId: newest.id };\n+  return { ok: true, runId: newest.id, checkRun: newest };\n }\n \n const stripEvalId = s => String(s ?? '').replace(/\\s*eval_id=\\S+/g, '').trim();\n@@ -543,6 +565,24 @@ export async function tryContractAsGrant(api, repo, root, pr, number, head, getC\n     return { optedIn: true, valid: false, state: 'invalid', code: 'contract_gate_failed', reason };\n   }\n \n+  const provenance = await verifyContractGateCheckRunProvenance({\n+    repo,\n+    head,\n+    checkRun: cg.checkRun,\n+    prNumber: number,\n+    fetchJson: (path) => api(path),\n+  });\n+  if (!provenance.ok) {\n+    if (!anyOpted) return { optedIn: false };\n+    return {\n+      optedIn: true,\n+      valid: false,\n+      state: 'invalid',\n+      code: provenance.code,\n+      reason: provenance.reason,\n+    };\n+  }\n+\n   let annotations;\n   try {\n     annotations = await paginated(api, `${root}/check-runs/${cg.runId}/annotations`, 5);\n@@ -570,10 +610,12 @@ export async function tryContractAsGrant(api, repo, root, pr, number, head, getC\n   }\n \n   // Strictly bind lookup to the hash validated by contract-gate-enrolled (CWE-863).\n+  const hasRestricted = Array.isArray(parsedOut.contract?.['restricted-files'])\n+    && parsedOut.contract['restricted-files'].length > 0;\n   const approval = approvedContractForTicket(\n     ledgerComments,\n     loaded.credential,\n-    { repo, ticket, hash: parsedOut.hash, requireMergeGrant: true, requireApprovePlans: false },\n+    { repo, ticket, hash: parsedOut.hash, requireMergeGrant: true, requireApprovePlans: hasRestricted },\n     nowMs,\n   );\n   if (!approval || approval.mergeGrant !== true) return { optedIn: false };\n@@ -614,9 +656,10 @@ export async function tryContractAsGrant(api, repo, root, pr, number, head, getC\n     filesTruncated,\n     contract: parsedOut.contract,\n     approval,\n-    ...(lockedPatterns ? { lockedPatterns } : {}),\n+    ...(lockedPatterns?.length ? { lockedPatterns } : {}),\n     contractGateResult: cg,\n     readFileAtHead,\n+    restrictedGrantVerified: hasRestricted && hasRestrictedContractApproval(approval),\n     now: nowMs,\n   });\n   const postEvalNowMs = nowMs + Math.max(0, Date.now() - entryWallMs);\n@@ -834,7 +877,9 @@ export async function checkPullRequest(api, repo, number, { mode = 'either', now\n       // merge path (checkContractGateEnrolledForMerge) keep enforcing\n       // contract-gate-enrolled for every enrolled PR, locked files or not.\n       const enrollment = classifyEnrollment(pr);\n-      const restrictedVerified = restricted?.ok === true && (restricted.restricted?.length ?? 0) > 0;\n+      const restrictedVerified = restricted?.ok === true\n+        && (restricted.restricted?.length ?? 0) > 0\n+        && restricted.authorizedBy !== 'contract';\n       if (enrollment.enrolled && !restrictedVerified) {\n         const cg = await checkContractGateEnrolled(api, root, head);\n         if (!cg.ok) {\ndiff --git a/bin/merge-pr.mjs b/bin/merge-pr.mjs\nindex f34487e..9adbae7 100644\n--- a/bin/merge-pr.mjs\n+++ b/bin/merge-pr.mjs\n@@ -13,7 +13,7 @@ import { readAppToken } from '../src/lib/github.js';\n import { extractGrantLines } from '../src/lib/grant-comment.js';\n import { classifyEnrollment, CONTRACT_GATE_ENROLLED_CHECK, resolveTrustedTicket } from '../src/lib/contract-binding.js';\n import { approvedContractForTicket } from '../src/lib/contract-grant.js';\n-import { evaluateContractAsGrant, parseContractGateAnnotations } from '../src/lib/contract-as-grant.js';\n+import { evaluateContractAsGrant, hasRestrictedContractApproval, parseContractGateAnnotations, verifyContractGateCheckRunProvenance } from '../src/lib/contract-as-grant.js';\n import { extractRestrictedGrantLines, findChangedRestrictedFiles, verifyRestrictedGrant, MAX_GRANT_LINES_PER_COMMENT } from '../src/lib/restricted-grant.js';\n import {\n   orderCommentsWithPriority,\n@@ -209,7 +209,7 @@ export async function checkContractGateEnrolledForMerge({ gh, repo, pr, head })\n     const state = newest.status === 'completed' ? newest.conclusion : newest.status;\n     return { ok: false, why: `newest ${CONTRACT_GATE_ENROLLED_CHECK} run is ${state}, not success` };\n   }\n-  return { ok: true, enrolled: true, runId: newest.id };\n+  return { ok: true, enrolled: true, runId: newest.id, checkRun: newest };\n }\n \n \n@@ -289,6 +289,21 @@ export async function verifiedRestrictedGrantExists({ gh, repo, pr, head, now =\n       }\n     }\n   }\n+  const cgGrant = await verifiedContractGrantExists({\n+    gh,\n+    repo,\n+    pr,\n+    head,\n+    now: typeof now === 'function' ? now() : now,\n+  });\n+  if (\n+    cgGrant.ok === true &&\n+    cgGrant.restrictedAuthorized === true &&\n+    Array.isArray(cgGrant.restrictedFiles) &&\n+    restricted.every((r) => cgGrant.restrictedFiles.includes(r.path))\n+  ) {\n+    return { ok: true, code: 'valid', authorizedBy: 'contract', hash: cgGrant.hash, restricted };\n+  }\n   return {\n     ok: false,\n     code: 'restricted_grant_missing',\n@@ -385,6 +400,27 @@ export async function verifiedContractGrantExists({ gh, repo, pr, head, now = Da\n   const cg = await checkContractGateEnrolledForMerge({ gh, repo, pr, head });\n   if (!cg.ok) return { ok: false, optedIn: Boolean(anyOpted), why: cg.why };\n \n+  const provenance = await verifyContractGateCheckRunProvenance({\n+    repo,\n+    head,\n+    checkRun: cg.checkRun,\n+    prNumber: pr.number,\n+    fetchJson: async (apiPath) => {\n+      const ghPath = apiPath.startsWith('/') ? apiPath.slice(1) : apiPath;\n+      const r = await gh(['api', ghPath]);\n+      if (r.code !== 0) throw new Error(`gh api failed (${r.code}) for ${ghPath}`);\n+      return JSON.parse(r.stdout);\n+    },\n+  });\n+  if (!provenance.ok) {\n+    return {\n+      ok: false,\n+      optedIn: Boolean(anyOpted),\n+      code: provenance.code,\n+      why: provenance.reason,\n+    };\n+  }\n+\n   const annotations = [];\n   for (let page = 1; page <= 5; page++) {\n     const r = await gh(['api', `repos/${repo}/check-runs/${cg.runId}/annotations?per_page=100&page=${page}`]);\n@@ -400,10 +436,12 @@ export async function verifiedContractGrantExists({ gh, repo, pr, head, now = Da\n   if (!parsedOut.ok) return { ok: false, optedIn: Boolean(anyOpted), why: parsedOut.reason, code: parsedOut.code };\n \n   // Strictly bind lookup to gate-validated contract hash (CWE-863).\n+  const hasRestricted = Array.isArray(parsedOut.contract?.['restricted-files'])\n+    && parsedOut.contract['restricted-files'].length > 0;\n   const approval = approvedContractForTicket(\n     ledgerComments,\n     credential,\n-    { repo, ticket, hash: parsedOut.hash, requireMergeGrant: true, requireApprovePlans: false },\n+    { repo, ticket, hash: parsedOut.hash, requireMergeGrant: true, requireApprovePlans: hasRestricted },\n     nowMs,\n   );\n   if (!approval || approval.mergeGrant !== true) {\n@@ -451,9 +489,10 @@ export async function verifiedContractGrantExists({ gh, repo, pr, head, now = Da\n     filesTruncated,\n     contract: parsedOut.contract,\n     approval,\n-    ...(lockedPatterns ? { lockedPatterns } : {}),\n+    ...(lockedPatterns?.length ? { lockedPatterns } : {}),\n     contractGateResult: cg,\n     readFileAtHead,\n+    restrictedGrantVerified: hasRestricted && hasRestrictedContractApproval(approval),\n     now: nowMs,\n   });\n   const postEvalNowMs = nowMs + Math.max(0, Date.now() - entryWallMs);\ndiff --git a/src/commands/ci.js b/src/commands/ci.js\nindex d3646a6..613779f 100644\n--- a/src/commands/ci.js\n+++ b/src/commands/ci.js\n@@ -7,6 +7,9 @@ import { failure, success } from '../lib/json.js'\n import { loadAnchor, verifyAttestation } from '../lib/attest.js'\n import { changedPaths, matchProtected, readAtCommit } from '../lib/protected.js'\n import { extractRestrictedGrantLines, findChangedRestrictedFiles, verifyRestrictedGrant, MAX_GRANT_LINES_PER_COMMENT } from '../lib/restricted-grant.js'\n+import { classifyEnrollment, CONTRACT_GATE_ENROLLED_CHECK, resolveTrustedTicket } from '../lib/contract-binding.js'\n+import { approvedContractForTicket } from '../lib/contract-grant.js'\n+import { evaluateContractAsGrant, hasRestrictedContractApproval, parseContractGateAnnotations, verifyContractGateCheckRunProvenance } from '../lib/contract-as-grant.js'\n import { matchesContractGlob } from '../lib/contract-format.js'\n import { checkBody } from '../lib/pr-body.js'\n import { createScope, describeFinding, PrivacyError, scanText } from '../lib/privacy.js'\n@@ -195,6 +198,9 @@ async function protectedPathChecks(context) {\n const RESTRICTED_GRANT_COMMENT_PAGES = 20\n const RESTRICTED_GRANT_ATTEMPTS = 500\n const RESTRICTED_GRANT_ATTEMPTS_PER_AUTHOR = 10\n+const CONTRACT_CHECK_RUN_PAGES = 10\n+const CONTRACT_ANNOTATION_PAGES = 5\n+const ACTIONS_APP_ID = 15368\n const RELAY_APP_ID = 6317207\n const RELAY_BOT_LOGIN = 'sdlc-grant-relay[bot]'\n const isRelayComment = c => c?.performed_via_github_app?.id === RELAY_APP_ID\n@@ -228,12 +234,15 @@ async function headFileEntries(cwd, env, base, head, files) {\n }\n \n /**\n- * PR issue comments, read-only. Authenticated with the workflow token when the\n- * runner provides one; unauthenticated reads work for public repositories.\n- * @param {string} repo @param {number} number @param {NodeJS.ProcessEnv} env\n- * @returns {Promise<{comments: Array<{id: unknown, body?: string}>, truncated: boolean}>}\n+ * Load gate GitHub API headers from the short-lived SDLC_GH_TOKEN_FILE (or env\n+ * fallback), run fn, and always delete the token file in finally before the\n+ * PR's test command can run. Failed removal fails closed.\n+ * @template T\n+ * @param {NodeJS.ProcessEnv} env\n+ * @param {(headers: Record<string, string>) => Promise<T>} fn\n+ * @returns {Promise<T>}\n  */\n-async function fetchPrComments(repo, number, env) {\n+async function withGateHeaders(env, fn) {\n   const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'sdlc-gate' }\n   // The workflow hands the token over through a short-lived file written by a\n   // process that already exited; this process's environment never holds it, so the\n@@ -246,35 +255,215 @@ async function fetchPrComments(repo, number, env) {\n     tokenFile = env.SDLC_GH_TOKEN_FILE\n     try { token = (await readFile(tokenFile, 'utf8')).trim() } catch { tokenFile = '' }\n   }\n-  if (!token) token = env.GITHUB_TOKEN || env.GH_TOKEN\n+  if (!token) token = env.GITHUB_TOKEN || env.GH_TOKEN || ''\n   if (token) headers.Authorization = `Bearer ${token}`\n-  const comments = []\n   let removed = !tokenFile\n+  let result\n   try {\n-    for (let page = 1; page <= RESTRICTED_GRANT_COMMENT_PAGES; page++) {\n-      const res = await fetch(`https://api.github.com/repos/${repo}/issues/${number}/comments?per_page=100&page=${page}`, { headers })\n-      if (!res.ok) throw new Error(`HTTP ${res.status}`)\n-      const items = await res.json()\n-      if (!Array.isArray(items)) throw new Error('comments response is not a list')\n-      comments.push(...items)\n-      if (items.length < 100) break\n-    }\n+    result = await fn(headers)\n   } finally {\n     if (tokenFile) {\n       try { await rm(tokenFile, { force: true }); removed = true } catch { removed = false }\n     }\n   }\n   if (!removed) throw new Error('cannot remove the gate token file before the PR test command runs')\n+  return result\n+}\n+\n+/**\n+ * PR issue comments, read-only.\n+ * @param {string} repo @param {number} number @param {Record<string, string>} headers\n+ * @returns {Promise<{comments: Array<{id: unknown, body?: string, user?: {id?: unknown, login?: string, type?: string}, performed_via_github_app?: {id?: unknown}}>, truncated: boolean}>}\n+ */\n+async function fetchPrComments(repo, number, headers) {\n+  const comments = []\n+  for (let page = 1; page <= RESTRICTED_GRANT_COMMENT_PAGES; page++) {\n+    const res = await fetch(`https://api.github.com/repos/${repo}/issues/${number}/comments?per_page=100&page=${page}`, { headers })\n+    if (!res.ok) throw new Error(`HTTP ${res.status}`)\n+    const items = await res.json()\n+    if (!Array.isArray(items)) throw new Error('comments response is not a list')\n+    comments.push(...items)\n+    if (items.length < 100) break\n+  }\n   return { comments, truncated: comments.length >= RESTRICTED_GRANT_COMMENT_PAGES * 100 }\n }\n \n+/**\n+ * Changed files between base...head from trusted git history.\n+ * @param {string} cwd @param {NodeJS.ProcessEnv} env @param {string} base @param {string} head\n+ * @returns {Promise<Array<{filename: string, status: string}>>}\n+ */\n+async function allChangedFileEntries(cwd, env, base, head) {\n+  const entries = []\n+  const diff = await exec('git', ['-c', `safe.directory=${cwd}`, '-c', 'core.quotepath=off', 'diff', '--no-renames', '--name-status', '-z', `${base}...${head}`, '--'], { cwd, env, maxBuffer: 64 * 1024 * 1024 })\n+  const tokens = diff.stdout.split('\\0')\n+  for (let i = 0; i + 1 < tokens.length; i += 2) {\n+    const code = tokens[i]\n+    const filename = tokens[i + 1]\n+    if (!code || !filename) continue\n+    entries.push({ filename, status: code.startsWith('A') ? 'added' : code.startsWith('D') ? 'removed' : 'modified' })\n+  }\n+  return entries\n+}\n+\n+/**\n+ * Contract-as-grant fallback for restricted files in `sdlc / gate`.\n+ * Mirrors bin/grant-valid.mjs and bin/merge-pr.mjs safety rules using shared helpers.\n+ * @param {{cwd: string, env: NodeJS.ProcessEnv, pr: any, repo: string, base: string, head: string, restricted: Array<{path: string, sha: string, status: string}>, paths: string[], credential: object, headers: Record<string, string>, nowMs: number}} args\n+ * @returns {Promise<{ok: true, hash: string} | {ok: false, reason: string}>}\n+ */\n+async function verifyContractAsGrantForGate({ cwd, env, pr, repo, base, head, restricted, paths, credential, headers, nowMs }) {\n+  const entryWallMs = Date.now()\n+  const enrollment = classifyEnrollment(pr)\n+  if (!enrollment.enrolled || enrollment.isFork) {\n+    return { ok: false, reason: 'PR is not enrolled for contract-as-grant' }\n+  }\n+  let headCommitMessage = ''\n+  try {\n+    headCommitMessage = (await exec('git', ['-c', `safe.directory=${cwd}`, 'log', '-1', '--format=%B', head], { cwd, env, maxBuffer: 4 * 1024 * 1024 })).stdout\n+  } catch {\n+    return { ok: false, reason: 'cannot read head commit message from git' }\n+  }\n+  const ticketResult = resolveTrustedTicket(pr, { headCommitMessage })\n+  if (!ticketResult?.ok || !ticketResult.ticket) {\n+    return { ok: false, reason: ticketResult?.reason || 'no trusted ticket found for contract-as-grant' }\n+  }\n+  const ticket = ticketResult.ticket\n+  let ledgerIssue\n+  try {\n+    const cfg = JSON.parse(await readAtCommit(cwd, env, base, 'rules/contract-grants.json'))\n+    ledgerIssue = cfg?.ledgerIssue\n+  } catch {\n+    return { ok: false, reason: 'cannot read rules/contract-grants.json at base commit' }\n+  }\n+  if (!Number.isSafeInteger(ledgerIssue) || ledgerIssue <= 0) {\n+    return { ok: false, reason: 'invalid ledgerIssue in rules/contract-grants.json' }\n+  }\n+  const ledgerComments = []\n+  for (let page = 1; page <= RESTRICTED_GRANT_COMMENT_PAGES; page++) {\n+    const res = await fetch(`https://api.github.com/repos/${repo}/issues/${ledgerIssue}/comments?per_page=100&page=${page}`, { headers })\n+    if (!res.ok) return { ok: false, reason: `cannot read contract ledger comments (HTTP ${res.status})` }\n+    const items = await res.json()\n+    if (!Array.isArray(items)) return { ok: false, reason: 'contract ledger comments response is not a list' }\n+    ledgerComments.push(...items)\n+    if (items.length < 100) break\n+  }\n+  if (ledgerComments.length >= RESTRICTED_GRANT_COMMENT_PAGES * 100) {\n+    const extraRes = await fetch(`https://api.github.com/repos/${repo}/issues/${ledgerIssue}/comments?per_page=100&page=${RESTRICTED_GRANT_COMMENT_PAGES + 1}`, { headers })\n+    if (!extraRes.ok) return { ok: false, reason: 'contract ledger comments reached read limit; failing closed' }\n+    const extra = await extraRes.json()\n+    if (!Array.isArray(extra) || extra.length > 0) {\n+      return { ok: false, reason: 'contract ledger comments exceed read limit; failing closed' }\n+    }\n+  }\n+  const rawRuns = []\n+  let runsTruncated = false\n+  for (let page = 1; page <= CONTRACT_CHECK_RUN_PAGES; page++) {\n+    const qs = `check_name=${encodeURIComponent(CONTRACT_GATE_ENROLLED_CHECK)}&filter=all&per_page=100&page=${page}`\n+    const res = await fetch(`https://api.github.com/repos/${repo}/commits/${head}/check-runs?${qs}`, { headers })\n+    if (!res.ok) return { ok: false, reason: `cannot read ${CONTRACT_GATE_ENROLLED_CHECK} check runs (HTTP ${res.status})` }\n+    const data = await res.json()\n+    if (!Array.isArray(data?.check_runs)) return { ok: false, reason: `${CONTRACT_GATE_ENROLLED_CHECK} check-runs response invalid` }\n+    rawRuns.push(...data.check_runs)\n+    if (data.check_runs.length < 100) break\n+    if (page === CONTRACT_CHECK_RUN_PAGES) runsTruncated = true\n+  }\n+  if (runsTruncated) {\n+    return { ok: false, reason: `${CONTRACT_GATE_ENROLLED_CHECK} check-runs pagination exceeded limit; failing closed` }\n+  }\n+  const matchingRuns = rawRuns.filter(r => r?.name === CONTRACT_GATE_ENROLLED_CHECK && r?.app?.id === ACTIONS_APP_ID)\n+  const newestRun = matchingRuns.sort((a, b) => (b?.id ?? 0) - (a?.id ?? 0))[0] ?? null\n+  if (!newestRun || newestRun.status !== 'completed' || newestRun.conclusion !== 'success') {\n+    return { ok: false, reason: `missing successful ${CONTRACT_GATE_ENROLLED_CHECK} check run` }\n+  }\n+  const provenance = await verifyContractGateCheckRunProvenance({\n+    repo,\n+    head,\n+    checkRun: newestRun,\n+    prNumber: pr?.number,\n+    fetchJson: async (apiPath) => {\n+      const res = await fetch(`https://api.github.com${apiPath}`, { headers })\n+      if (!res.ok) throw new Error(`HTTP ${res.status}`)\n+      return res.json()\n+    },\n+  })\n+  if (!provenance.ok) {\n+    return { ok: false, reason: provenance.reason }\n+  }\n+  const annotations = []\n+  for (let page = 1; page <= CONTRACT_ANNOTATION_PAGES; page++) {\n+    const res = await fetch(`https://api.github.com/repos/${repo}/check-runs/${newestRun.id}/annotations?per_page=100&page=${page}`, { headers })\n+    if (!res.ok) return { ok: false, reason: `cannot read ${CONTRACT_GATE_ENROLLED_CHECK} annotations (HTTP ${res.status})` }\n+    const items = await res.json()\n+    if (!Array.isArray(items)) return { ok: false, reason: `${CONTRACT_GATE_ENROLLED_CHECK} annotations response is not a list` }\n+    annotations.push(...items)\n+    if (items.length < 100) break\n+  }\n+  const parsedOut = parseContractGateAnnotations(annotations, { repo, ticket, head })\n+  if (!parsedOut.ok) {\n+    return { ok: false, reason: parsedOut.reason || 'invalid contract-gate-enrolled annotations' }\n+  }\n+  const hasRestricted = Array.isArray(parsedOut.contract?.['restricted-files'])\n+    && parsedOut.contract['restricted-files'].length > 0\n+  if (!hasRestricted) {\n+    return { ok: false, reason: 'contract declares no restricted-files' }\n+  }\n+  const approval = approvedContractForTicket(\n+    ledgerComments,\n+    credential,\n+    { repo, ticket, hash: parsedOut.hash, requireMergeGrant: true, requireApprovePlans: true },\n+    nowMs,\n+  )\n+  if (!approval || !hasRestrictedContractApproval(approval)) {\n+    return { ok: false, reason: 'no valid contract approval with approvePlans and mergeWhenReady' }\n+  }\n+  const allChangedFiles = await allChangedFileEntries(cwd, env, base, head)\n+  /** @param {string} filePath */\n+  const readFileAtHead = async filePath => {\n+    try {\n+      const { stdout } = await exec('git', ['-c', `safe.directory=${cwd}`, 'show', `${head}:${filePath}`], { cwd, env, encoding: 'buffer', maxBuffer: 16 * 1024 * 1024 })\n+      return stdout\n+    } catch {\n+      return null\n+    }\n+  }\n+  const evalRes = await evaluateContractAsGrant({\n+    pr,\n+    headCommitMessage,\n+    repo,\n+    head,\n+    files: allChangedFiles,\n+    filesTruncated: false,\n+    contract: parsedOut.contract,\n+    approval,\n+    lockedPatterns: paths,\n+    contractGateResult: { ok: true, runId: newestRun.id },\n+    readFileAtHead,\n+    restrictedGrantVerified: hasRestricted && hasRestrictedContractApproval(approval),\n+    now: nowMs,\n+  })\n+  const postEvalNowMs = nowMs + Math.max(0, Date.now() - entryWallMs)\n+  if (evalRes.valid && evalRes.grantExp && Date.parse(evalRes.grantExp) <= postEvalNowMs) {\n+    return { ok: false, reason: `contract merge grant expired at ${evalRes.grantExp}` }\n+  }\n+  if (\n+    evalRes.valid &&\n+    evalRes.restrictedAuthorized === true &&\n+    Array.isArray(evalRes.restrictedFiles) &&\n+    restricted.every(r => evalRes.restrictedFiles.includes(r.path))\n+  ) {\n+    return { ok: true, hash: evalRes.hash }\n+  }\n+  return { ok: false, reason: evalRes.reason || 'contract-as-grant rejected restricted files' }\n+}\n+\n /**\n  * Restricted-files grant enforcement (JAM-428). The changed locked files and their\n  * head blob SHAs are built from trusted git history, the credential is read from the\n  * PR base commit, and the signed grant line must verify against them. Fails closed\n  * on missing, expired, mismatched or unverifiable grants.\n  * @param {import('../cli.js').CommandContext} context\n- * @param {{base: string, head: string, repo: string, number: number, hits: {file: string, entry: string}[], paths: string[]}} args\n+ * @param {{base: string, head: string, repo?: string, number?: number, hits: {file: string, entry: string}[], paths: string[]}} args\n  * @returns {Promise<{name: string, status: string, message: string}[]>}\n  */\n async function restrictedGrantChecks(context, { base, head, hits, paths }) {\n@@ -292,11 +481,12 @@ async function restrictedGrantChecks(context, { base, head, hits, paths }) {\n   // Repo, PR number and the head repository are needed only for the restricted\n   // comment scan, never for ordinary PRs; a missing or forked identity fails\n   // closed on the same message that names the changed locked files.\n+  let pr\n   let repo = ''\n   let headRepo\n   let number\n   try {\n-    const pr = JSON.parse(await readFile(context.env.GITHUB_EVENT_PATH || '', 'utf8'))?.pull_request\n+    pr = JSON.parse(await readFile(context.env.GITHUB_EVENT_PATH || '', 'utf8'))?.pull_request\n     repo = pr?.base?.repo?.full_name\n     headRepo = pr?.head?.repo?.full_name\n     number = pr?.number\n@@ -318,50 +508,81 @@ async function restrictedGrantChecks(context, { base, head, hits, paths }) {\n   if (!credential || typeof credential !== 'object' || Array.isArray(credential)) {\n     return failClosed('grant credential at the PR base commit is not an object; failing closed')\n   }\n-  let commentData\n   try {\n-    commentData = await fetchPrComments(repo, number, context.env)\n-  } catch {\n-    return failClosed('cannot read PR comments to verify a restricted-files grant; failing closed')\n-  }\n-  if (commentData.truncated) return failClosed('PR comment scan limit reached; failing closed')\n-  let attempts = 0\n-  let skippedByAuthorCap = 0\n-  let lastReason = 'no sdlc-restricted-grant-v1 line found'\n-  // Candidate order follows RELAY IDENTITY, never comment body text (any commenter\n-  // can write the prefix): relayed comments first, newest first within each bucket,\n-  // and untrusted authors are capped so a flood of malformed lines cannot exhaust\n-  // the scan before an older, valid relayed grant is reached.\n-  const byIdDesc = (a, b) => (Number(b?.id) || 0) - (Number(a?.id) || 0)\n-  const comments = [...commentData.comments].sort(byIdDesc)\n-  const prioritized = [\n-    ...comments.filter(isRelayComment),\n-    ...comments.filter(c => !isRelayComment(c)),\n-  ]\n-  const authorAttempts = new Map()\n-  for (const comment of prioritized) {\n-    const relay = isRelayComment(comment)\n-    const authorKey = relay ? 'relay' : String(comment?.user?.id ?? comment?.user?.login ?? 'unknown')\n-    for (const line of extractRestrictedGrantLines(String(comment?.body ?? ''), MAX_GRANT_LINES_PER_COMMENT)) {\n-      if (!relay) {\n-        const used = authorAttempts.get(authorKey) ?? 0\n-        if (used >= RESTRICTED_GRANT_ATTEMPTS_PER_AUTHOR) { skippedByAuthorCap++; continue }\n-        authorAttempts.set(authorKey, used + 1)\n-      }\n-      if (attempts++ >= RESTRICTED_GRANT_ATTEMPTS) return failClosed(`restricted-grant verification limit reached (skipped ${skippedByAuthorCap} capped lines); failing closed`)\n-      let result\n+    return await withGateHeaders(context.env, async headers => {\n+      let commentData\n       try {\n-        result = verifyRestrictedGrant({ input: line, credential, expected: { repo, pr: number, head, files: restricted }, now: Date.now() })\n+        commentData = await fetchPrComments(repo, number, headers)\n       } catch {\n-        result = { valid: false, reason: 'malformed' }\n+        return failClosed('cannot read PR comments to verify a restricted-files grant; failing closed')\n       }\n-      if (result.valid) {\n-        return [{ name, status: 'pass', message: `verified sdlc-restricted-grant-v1 covers ${summary}` }]\n+      if (commentData.truncated) return failClosed('PR comment scan limit reached; failing closed')\n+      let attempts = 0\n+      let skippedByAuthorCap = 0\n+      let lastReason = 'no sdlc-restricted-grant-v1 line found'\n+      // Candidate order follows RELAY IDENTITY, never comment body text (any commenter\n+      // can write the prefix): relayed comments first, newest first within each bucket,\n+      // and untrusted authors are capped so a flood of malformed lines cannot exhaust\n+      // the scan before an older, valid relayed grant is reached.\n+      const byIdDesc = (a, b) => (Number(b?.id) || 0) - (Number(a?.id) || 0)\n+      const comments = [...commentData.comments].sort(byIdDesc)\n+      const prioritized = [\n+        ...comments.filter(isRelayComment),\n+        ...comments.filter(c => !isRelayComment(c)),\n+      ]\n+      const authorAttempts = new Map()\n+      for (const comment of prioritized) {\n+        const relay = isRelayComment(comment)\n+        const authorKey = relay ? 'relay' : String(comment?.user?.id ?? comment?.user?.login ?? 'unknown')\n+        for (const line of extractRestrictedGrantLines(String(comment?.body ?? ''), MAX_GRANT_LINES_PER_COMMENT)) {\n+          if (!relay) {\n+            const used = authorAttempts.get(authorKey) ?? 0\n+            if (used >= RESTRICTED_GRANT_ATTEMPTS_PER_AUTHOR) { skippedByAuthorCap++; continue }\n+            authorAttempts.set(authorKey, used + 1)\n+          }\n+          if (attempts++ >= RESTRICTED_GRANT_ATTEMPTS) return failClosed(`restricted-grant verification limit reached (skipped ${skippedByAuthorCap} capped lines); failing closed`)\n+          let result\n+          try {\n+            result = verifyRestrictedGrant({ input: line, credential, expected: { repo, pr: number, head, files: restricted }, now: Date.now() })\n+          } catch {\n+            result = { valid: false, reason: 'malformed' }\n+          }\n+          if (result.valid) {\n+            return [{ name, status: 'pass', message: `verified sdlc-restricted-grant-v1 covers ${summary}` }]\n+          }\n+          lastReason = String(result.reason ?? 'malformed')\n+        }\n       }\n-      lastReason = String(result.reason ?? 'malformed')\n-    }\n+      let contractReason = 'contract-as-grant verification failed'\n+      try {\n+        const cg = await verifyContractAsGrantForGate({\n+          cwd: context.cwd,\n+          env: context.env,\n+          pr,\n+          repo,\n+          base,\n+          head,\n+          restricted,\n+          paths,\n+          credential,\n+          headers,\n+          nowMs: Date.now(),\n+        })\n+        if (cg.ok) {\n+          return [{ name, status: 'pass', message: `verified contract-as-grant (${cg.hash.slice(0, 8)}) covers ${summary}` }]\n+        }\n+        contractReason = cg.reason || contractReason\n+      } catch (err) {\n+        contractReason = err instanceof Error && err.message ? err.message : contractReason\n+      }\n+      return failClosed(\n+        `PR changes ${restricted.length} protected path(s) and needs either verified contract-as-grant authorization (${contractReason}) or a per-PR sdlc-restricted-grant-v1 (${lastReason}): ${summary}`,\n+      )\n+    })\n+  } catch (error) {\n+    const msg = error instanceof Error && error.message ? error.message : 'cannot verify restricted-files grant; failing closed'\n+    return failClosed(msg)\n   }\n-  return failClosed(`PR changes ${restricted.length} protected path(s) and needs a verified sdlc-restricted-grant-v1 (${lastReason}): ${summary}`)\n }\n \n /**\ndiff --git a/src/lib/contract-as-grant.js b/src/lib/contract-as-grant.js\nindex 7a9254b..74fe75c 100644\n--- a/src/lib/contract-as-grant.js\n+++ b/src/lib/contract-as-grant.js\n@@ -13,6 +13,11 @@ import { resolveTrustedTicket } from './contract-binding.js';\n import { scopeContract } from './proof-contract.js';\n \n export const CONTRACT_GATE_OUTPUT_TITLE = 'sdlc-contract-gate-output-v1';\n+export const CONTRACT_GATE_WORKFLOW_PATH = '.github/workflows/contract-gate.yml';\n+export const CONTRACT_GATE_WORKFLOW_EVENT = 'pull_request_target';\n+const CONTRACT_GATE_CHECK_NAME = 'contract-gate-enrolled';\n+const CONTRACT_GATE_ACTIONS_APP_ID = 15368;\n+const REPO_RE = /^[A-Za-z0-9_.-]+\\/[A-Za-z0-9_.-]+$/;\n export const MAX_ANNOTATION_MESSAGE_LENGTH = 4096;\n export const MAX_ANNOTATION_CHUNK_LENGTH = 3500;\n const MAX_ANNOTATION_PARTS = 50;\n@@ -70,6 +75,122 @@ function validateRestrictedFiles(restrictedFiles, allowedFiles, locked = LOCKED)\n   return [...seen].sort();\n }\n \n+export async function verifyContractGateCheckRunProvenance({\n+  repo,\n+  head,\n+  checkRun,\n+  prNumber,\n+  fetchJson,\n+} = {}) {\n+  const fail = (reason) => ({\n+    ok: false,\n+    code: 'contract_gate_provenance_failed',\n+    reason,\n+  });\n+\n+  if (typeof repo !== 'string' || !REPO_RE.test(repo)) {\n+    return fail('invalid repository identifier for contract-gate check-run provenance');\n+  }\n+  if (!SHA40_RE.test(head ?? '')) {\n+    return fail('invalid head SHA for contract-gate check-run provenance');\n+  }\n+  if (typeof fetchJson !== 'function') {\n+    return fail('missing provenance fetcher for contract-gate check-run provenance');\n+  }\n+  if (\n+    !checkRun ||\n+    typeof checkRun !== 'object' ||\n+    Array.isArray(checkRun) ||\n+    !Number.isSafeInteger(checkRun.id) ||\n+    checkRun.id <= 0\n+  ) {\n+    return fail('invalid contract-gate-enrolled check run object for provenance verification');\n+  }\n+  if (checkRun.name !== CONTRACT_GATE_CHECK_NAME) {\n+    return fail(`unexpected check run name ${String(checkRun.name)} for contract-gate provenance`);\n+  }\n+  if (checkRun.app?.id !== CONTRACT_GATE_ACTIONS_APP_ID) {\n+    return fail(`check run app id ${String(checkRun.app?.id)} does not match GitHub Actions app for provenance`);\n+  }\n+  if (checkRun.status !== 'completed' || checkRun.conclusion !== 'success') {\n+    return fail('contract-gate-enrolled check run is not completed successfully for provenance');\n+  }\n+  if (checkRun.head_sha !== undefined && checkRun.head_sha !== head) {\n+    return fail(`contract-gate-enrolled check run head_sha does not match ${head.slice(0, 7)} for provenance`);\n+  }\n+\n+  let job;\n+  try {\n+    job = await fetchJson(`/repos/${repo}/actions/jobs/${checkRun.id}`);\n+  } catch (err) {\n+    const detail = err instanceof Error && err.message ? `: ${err.message}` : '';\n+    return fail(`could not resolve Actions job ${checkRun.id} for contract-gate check-run provenance${detail}`);\n+  }\n+  if (!job || typeof job !== 'object' || Array.isArray(job)) {\n+    return fail(`invalid Actions job response for ${checkRun.id} during contract-gate provenance check`);\n+  }\n+  if (job.id !== checkRun.id) {\n+    return fail(`Actions job id ${String(job.id)} does not match check run id ${checkRun.id} for provenance`);\n+  }\n+  if (job.name !== CONTRACT_GATE_CHECK_NAME) {\n+    return fail(`Actions job name ${String(job.name)} does not match ${CONTRACT_GATE_CHECK_NAME} for provenance`);\n+  }\n+  const expectedCheckRunUrl = `https://api.github.com/repos/${repo}/check-runs/${checkRun.id}`;\n+  if (job.check_run_url !== expectedCheckRunUrl) {\n+    return fail(`Actions job check_run_url does not match expected check run URL for provenance`);\n+  }\n+  if (job.head_sha !== head) {\n+    return fail(`Actions job head_sha does not match ${head.slice(0, 7)} for provenance`);\n+  }\n+  if (job.status !== 'completed' || job.conclusion !== 'success') {\n+    return fail('Actions job is not completed successfully for contract-gate provenance');\n+  }\n+  if (!Number.isSafeInteger(job.run_id) || job.run_id <= 0) {\n+    return fail(`Actions job ${checkRun.id} has invalid run_id for contract-gate provenance`);\n+  }\n+\n+  let run;\n+  try {\n+    run = await fetchJson(`/repos/${repo}/actions/runs/${job.run_id}`);\n+  } catch (err) {\n+    const detail = err instanceof Error && err.message ? `: ${err.message}` : '';\n+    return fail(`could not resolve workflow run ${job.run_id} for contract-gate check-run provenance${detail}`);\n+  }\n+  if (!run || typeof run !== 'object' || Array.isArray(run)) {\n+    return fail(`invalid workflow run response for ${job.run_id} during contract-gate provenance check`);\n+  }\n+  if (run.id !== job.run_id) {\n+    return fail(`workflow run id ${String(run.id)} does not match job run_id ${job.run_id} for provenance`);\n+  }\n+  if (run.path !== CONTRACT_GATE_WORKFLOW_PATH) {\n+    return fail(`workflow run path ${String(run.path)} is not ${CONTRACT_GATE_WORKFLOW_PATH} for provenance`);\n+  }\n+  if (run.event !== CONTRACT_GATE_WORKFLOW_EVENT) {\n+    return fail(`workflow run event ${String(run.event)} is not ${CONTRACT_GATE_WORKFLOW_EVENT} for provenance`);\n+  }\n+  if (run.repository?.full_name !== repo) {\n+    return fail(`workflow run repository ${String(run.repository?.full_name)} does not match ${repo} for provenance`);\n+  }\n+  const headMatchesDirect = run.head_sha === head;\n+  const headMatchesPr =\n+    Array.isArray(run.pull_requests) &&\n+    run.pull_requests.some(\n+      (p) => p?.head?.sha === head && (prNumber === undefined || p?.number === prNumber),\n+    );\n+  if (!headMatchesDirect && !headMatchesPr) {\n+    return fail(`workflow run ${job.run_id} is not bound to head SHA ${head.slice(0, 7)} for provenance`);\n+  }\n+\n+  return {\n+    ok: true,\n+    checkRunId: checkRun.id,\n+    jobId: job.id,\n+    runId: run.id,\n+    workflowPath: run.path,\n+    event: run.event,\n+  };\n+}\n+\n export function formatContractGateAnnotations({\n   repo,\n   ticket,\n@@ -437,6 +558,14 @@ export function checkNoLockedPaths(\n   return { ok: true };\n }\n \n+export function hasRestrictedContractApproval(approval) {\n+  if (!approval || approval.mergeGrant !== true) return false;\n+  if (approval.permissions !== undefined) {\n+    return approval.permissions?.approvePlans === true && approval.permissions?.mergeWhenReady === true;\n+  }\n+  return true;\n+}\n+\n export async function evaluateContractAsGrant({\n   pr,\n   headCommitMessage,\n@@ -535,11 +664,18 @@ export async function evaluateContractAsGrant({\n     };\n   }\n \n+  const contractRestrictedFiles = Array.isArray(contract?.['restricted-files'])\n+    ? contract['restricted-files']\n+    : [];\n+  const effectiveRestrictedGrantVerified =\n+    restrictedGrantVerified === true &&\n+    hasRestrictedContractApproval(approval) &&\n+    contractRestrictedFiles.length > 0 &&\n+    contractRestrictedFiles.every((p) => contract['allowed-files'].includes(p));\n+\n   const lockCheck = checkNoLockedPaths(files, lockedPatterns, {\n-    restrictedGrantVerified: restrictedGrantVerified === true,\n-    restrictedFiles: Array.isArray(contract?.['restricted-files'])\n-      ? contract['restricted-files']\n-      : [],\n+    restrictedGrantVerified: effectiveRestrictedGrantVerified,\n+    restrictedFiles: contractRestrictedFiles,\n   });\n   if (!lockCheck.ok) {\n     return {\n@@ -582,6 +718,8 @@ export async function evaluateContractAsGrant({\n     grantExp: approval.exp,\n     ticket,\n     hash: approval.hash,\n+    restrictedFiles: contractRestrictedFiles,\n+    restrictedAuthorized: effectiveRestrictedGrantVerified,\n     reason: `Contract-as-grant verified for ${ticket} (${approval.hash.slice(0, 8)}), expires ${approval.exp}.`,\n   };\n }\n";
    const liveGv = readFileSync(join(REPO_ROOT, "bin/grant-valid.mjs"), "utf8");
    if (liveGv.includes("hasRestrictedContractApproval")) {
      execFileSync("git", ["apply", "--reverse", "-"], { cwd: dir, input: JAM469_DIFF });
    }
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
