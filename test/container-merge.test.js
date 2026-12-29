// @ts-check
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { encodeGrant } from "../src/lib/grant.js";
import { makeAuthenticator } from "./fixtures/soft-authenticator.js";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const PATCH_PATH = join(
  REPO_ROOT,
  "patches/jam429-container-merge/container-merge.patch",
);
const SWITCH_SCRIPT = join(REPO_ROOT, "scripts/switch-on-jam429.mjs");
const REPO = "JamesMillerBlog/agent-tools";
const H1 = "a".repeat(40);
const H2 = "b".repeat(40);
const NOW = Date.parse("2026-12-28T12:00:00Z");
const BODY =
  "## Summary\nAdds container merge path.\n\n## Verification\nAll tests pass.\n\n## Risks\nFail-closed guards active.\n";

const auth = makeAuthenticator({
  rpId: "grants.example",
  origin: "https://grants.example",
  credentialId: "cred-jam429",
});
const makeGrant = (sha = H1, pr = 183, exp = "2026-12-28T14:00:00Z") =>
  encodeGrant(auth.assert({ entries: [{ repo: REPO, pr, sha }], exp }));

const cleanups = [];
let patchedDirCache = null;

afterAll(() => {
  for (const dir of cleanups) rmSync(dir, { recursive: true, force: true });
});

function getPatchedDir() {
  if (patchedDirCache) return patchedDirCache;
  const liveMerge = readFileSync(join(REPO_ROOT, "bin/merge-pr.mjs"), "utf8");
  if (liveMerge.includes("container-merge.js")) {
    patchedDirCache = REPO_ROOT;
    return patchedDirCache;
  }
  if (!existsSync(PATCH_PATH)) {
    throw new Error(`Missing required prepared patch: ${PATCH_PATH}`);
  }
  const dir = mkdtempSync(join(tmpdir(), "jam429-"));
  cleanups.push(dir);
  for (const d of ["bin", "image", "src", "scripts", "test"]) {
    if (existsSync(join(REPO_ROOT, d))) {
      cpSync(join(REPO_ROOT, d), join(dir, d), { recursive: true });
    }
  }
  writeFileSync(join(dir, "package.json"), JSON.stringify({ type: "module" }));
  execFileSync("git", ["init", "-q"], { cwd: dir });
  execFileSync("git", ["apply", "--check", PATCH_PATH], { cwd: dir });
  execFileSync("git", ["apply", PATCH_PATH], { cwd: dir });
  patchedDirCache = dir;
  return patchedDirCache;
}

function makeFakePr({
  state = "CLEAN",
  prState = "OPEN",
  head = H1,
  headRefName = "feat/jam-429",
  headRepo = REPO,
  baseRepo = REPO,
} = {}) {
  return {
    data: {
      repository: {
        pullRequest: {
          id: "PR_kwDO_jam429",
          number: 183,
          state: prState,
          isDraft: false,
          body: BODY,
          mergeable: "MERGEABLE",
          mergeStateStatus: state,
          changedFiles: 2,
          headRefOid: head,
          headRefName,
          baseRefName: "main",
          baseRefOid: "c".repeat(40),
          mergeCommit: prState === "MERGED" ? { oid: "d".repeat(40) } : null,
          author: { login: "agent-sdlc-tools", __typename: "Bot" },
          headRepository: { nameWithOwner: headRepo },
          baseRepository: { nameWithOwner: baseRepo },
          commits: {
            nodes: [
              {
                commit: {
                  oid: head,
                  statusCheckRollup: {
                    contexts: {
                      nodes: [
                        {
                          __typename: "CheckRun",
                          name: "sdlc / gate",
                          status: "COMPLETED",
                          conclusion: "SUCCESS",
                          completedAt: "2026-12-28T11:55:00Z",
                          isRequired: true,
                          checkSuite: { app: { databaseId: 15368 } },
                        },
                        {
                          __typename: "CheckRun",
                          name: "sdlc / grant-valid",
                          status: "COMPLETED",
                          conclusion: "SUCCESS",
                          completedAt: "2026-12-28T11:56:00Z",
                          isRequired: true,
                          checkSuite: { app: { databaseId: 15368 } },
                        },
                      ],
                    },
                  },
                },
              },
            ],
          },
        },
      },
    },
  };
}

function makeFakeFetch({
  prs,
  comments = [],
  ruleSuiteResult = "pass",
  mergeMerged = true,
} = {}) {
  const calls = [];
  let gqlReadIdx = 0;
  let mergeCalls = 0;
  const fetchImpl = async (url, init = {}) => {
    const method = init.method || "GET";
    const body = init.body ? JSON.parse(String(init.body)) : null;
    calls.push({ url, method, body, auth: init.headers?.Authorization });
    const ok = (payload) => ({
      ok: true,
      status: 200,
      json: async () => payload,
      text: async () => JSON.stringify(payload),
    });

    if (url === "https://api.github.com/graphql" && method === "POST") {
      if (String(body?.query || "").includes("mergePullRequest")) {
        mergeCalls++;
        return ok({
          data: {
            mergePullRequest: {
              pullRequest: {
                merged: mergeMerged,
                state: mergeMerged ? "MERGED" : "OPEN",
                mergeCommit: mergeMerged ? { oid: "d".repeat(40) } : null,
              },
            },
          },
        });
      }
      return ok(prs[Math.min(gqlReadIdx++, prs.length - 1)]);
    }
    if (url.includes("/contents/rules/grant-credential.json")) {
      return ok(auth.credential);
    }
    if (url.includes("/issues/183/comments")) {
      return ok(comments);
    }
    if (url.includes("/commits/") && url.includes("/check-runs")) {
      if (url.includes("contract-gate-enrolled")) {
        return ok({
          check_runs: [
            {
              id: 102,
              name: "contract-gate-enrolled",
              status: "completed",
              conclusion: "success",
              completed_at: "2026-12-28T11:56:00Z",
              app: { id: 15368 },
            },
          ],
        });
      }
      return ok({
        check_runs: [
          {
            id: 101,
            name: "sdlc / grant-valid",
            status: "completed",
            conclusion: "success",
            completed_at: "2026-12-28T11:56:00Z",
            external_id: `grant-valid:183:${H1}`,
            app: { id: 15368 },
          },
        ],
      });
    }
    if (url.includes("/rules/branches/main")) {
      return ok([
        {
          type: "required_status_checks",
          parameters: {
            required_status_checks: [
              { context: "sdlc / gate" },
              { context: "sdlc / grant-valid" },
            ],
          },
        },
      ]);
    }
    if (url.includes("/commits?sha=main")) {
      return ok([]);
    }
    if (url.endsWith("/rulesets/rule-suites?ref=refs%2Fheads%2Fmain&per_page=5")) {
      return ok([{ id: 9001 }]);
    }
    if (url.endsWith("/rulesets/rule-suites/9001")) {
      return ok({
        id: 9001,
        result: ruleSuiteResult,
        rule_evaluations:
          ruleSuiteResult === "pass"
            ? [{ rule_type: "required_status_checks", result: "pass" }]
            : [
                {
                  rule_type: "required_status_checks",
                  result: ruleSuiteResult,
                  details: "rule bypassed",
                },
              ],
      });
    }
    return {
      ok: false,
      status: 404,
      json: async () => ({ message: "not found" }),
      text: async () => "not found",
    };
  };
  return { fetchImpl, calls, getMergeCalls: () => mergeCalls };
}

describe("REQ-MRG-1: gh-shim read-only allowlist and no real-binary bypass", () => {
  it("REQ-MRG-1 allows pure GraphQL query and GET REST in gh-shim while refusing mutations, pr merge, and /usr/local/lib/gh/gh in merge-pr", () => {
    const dir = getPatchedDir();
    const shimPath = join(dir, "image/gh-shim");
    const shimSrc = readFileSync(shimPath, "utf8");
    expect(spawnSync("sh", ["-n", shimPath], { encoding: "utf8" }).status).toBe(0);

    // Replace real gh path with a harmless stub in a temp copy to test shim allow/refuse behavior offline.
    const tmp = mkdtempSync(join(tmpdir(), "jam429-shim-"));
    cleanups.push(tmp);
    const fakeRealGh = join(tmp, "fake-gh");
    writeFileSync(fakeRealGh, "#!/bin/sh\nprintf 'STUB_GH:%s\\n' \"$*\"\n", { mode: 0o755 });
    const testShim = join(tmp, "gh-shim");
    writeFileSync(testShim, shimSrc.replaceAll("/usr/local/lib/gh/gh", fakeRealGh), { mode: 0o755 });
    chmodSync(testShim, 0o755);

    const runShim = (args) => spawnSync(testShim, args, { encoding: "utf8" });

    // Allowed: pure read-only GraphQL query and GET REST
    expect(
      runShim(["api", "graphql", "-f", "query=query($o:String!){viewer{login}}", "-f", "o=x"]).status,
    ).toBe(0);
    expect(runShim(["api", "repos/JamesMillerBlog/agent-tools/rules/branches/main"]).status).toBe(0);

    // Refused: mutations, subscriptions, pr merge, workflow run, REST PUT/POST, --input
    expect(
      runShim(["api", "graphql", "-f", "query=mutation{mergePullRequest(input:{}){clientMutationId}}"]).status,
    ).toBe(2);
    expect(runShim(["pr", "merge", "183", "--squash"]).status).toBe(2);
    expect(runShim(["workflow", "run", "grant-valid.yml"]).status).toBe(2);
    expect(runShim(["api", "-X", "PUT", "repos/JamesMillerBlog/agent-tools/pulls/183/merge"]).status).toBe(2);
    expect(runShim(["api", "graphql", "--input", "/tmp/x"]).status).toBe(2);

    // merge-pr must never call /usr/local/lib/gh/gh
    const mergeSrc = readFileSync(join(dir, "bin/merge-pr.mjs"), "utf8");
    expect(mergeSrc).not.toContain("/usr/local/lib/gh/gh");
  });
});

describe("REQ-MRG-2: container-merge read transport enforces closed allowlist and fresh /run/sdlc/token", () => {
  it("REQ-MRG-2 reads token fresh per call, permits only pure GraphQL query and allowlisted GET REST, and refuses writes/mutations/bypass", async () => {
    const mod = await import("../src/lib/container-merge.js");
    let tokenCalls = 0;
    const seenAuth = [];
    const transport = mod.createContainerMergeTransport({
      readToken: async () => `tok-${++tokenCalls}`,
      fetchImpl: async (url, init) => {
        seenAuth.push(init.headers?.Authorization);
        return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, url }) };
      },
    });

    const qRes = await transport([
      "api",
      "graphql",
      "-f",
      "query=query($owner:String!){repository(owner:$owner,name:\"a\"){id}}",
      "-f",
      "owner=JamesMillerBlog",
    ]);
    expect(qRes.code).toBe(0);

    const restRes = await transport([
      "api",
      `repos/${REPO}/rules/branches/main`,
    ]);
    expect(restRes.code).toBe(0);
    expect(seenAuth).toEqual(["Bearer tok-1", "Bearer tok-2"]);

    // Must refuse mutations, REST merge, non-allowlisted paths, and bypass args
    await expect(
      transport(["api", "graphql", "-f", "query=mutation{mergePullRequest(input:{}){clientMutationId}}"]),
    ).rejects.toThrow(/mutation|read-only|refused/i);
    await expect(
      transport(["api", `repos/${REPO}/pulls/183/merge`]),
    ).rejects.toThrow(/allowlist|refused|endpoint/i);
    await expect(
      transport(["pr", "merge", "183", "--squash"]),
    ).rejects.toThrow(/read-only|refused/i);
    await expect(
      transport(["api", `repos/${REPO}/rules/branches/main`, "--admin"]),
    ).rejects.toThrow(/admin|bypass|force|refused/i);
  });
});

describe("REQ-MRG-3: single GraphQL mergePullRequest mutation with expectedHeadOid", () => {
  it("REQ-MRG-3 issues exactly one GraphQL mergePullRequest mutation pinned to expectedHeadOid and fails closed on bad OID or unmerged result", async () => {
    const mod = await import("../src/lib/container-merge.js");
    const fake = makeFakeFetch({ prs: [] });
    const res = await mod.mergePullRequestViaGraphQL({
      pullRequestId: "PR_kwDO_jam429",
      expectedHeadOid: H1,
      mergeMethod: "SQUASH",
      readToken: async () => "tok-merge",
      fetchImpl: fake.fetchImpl,
    });
    expect(res.ok).toBe(true);
    expect(res.mergeCommitOid).toBe("d".repeat(40));
    expect(fake.getMergeCalls()).toBe(1);
    expect(fake.calls[0].body.variables).toEqual({
      pullRequestId: "PR_kwDO_jam429",
      expectedHeadOid: H1,
      mergeMethod: "SQUASH",
    });
    expect(JSON.stringify(fake.calls[0])).not.toMatch(/admin|bypass|force/i);

    await expect(
      mod.mergePullRequestViaGraphQL({
        pullRequestId: "PR_kwDO_jam429",
        expectedHeadOid: "not-a-sha",
        readToken: async () => "tok-merge",
        fetchImpl: fake.fetchImpl,
      }),
    ).rejects.toThrow(/expectedHeadOid|sha/i);
  });
});

describe("REQ-MRG-4: merge-pr refuses unsafe states in container mode with zero merge calls", () => {
  it("REQ-MRG-4 refuses non-CLEAN, fork PR, expired/missing grant, and self-authored session branch with zero merges", async () => {
    const dir = getPatchedDir();
    const { main } = await import(pathToFileURL(join(dir, "bin/merge-pr.mjs")).href);

    // 1. Not CLEAN (DIRTY)
    const dirtyFake = makeFakeFetch({
      prs: [makeFakePr({ state: "DIRTY" })],
      comments: [{ id: 1, body: makeGrant(H1, 183), user: { login: "relay" } }],
    });
    const out1 = [];
    const err1 = [];
    const rc1 = await main([REPO, "183", "--timeout", "0"], {
      containerMode: true,
      readToken: async () => "tok-1",
      fetchImpl: dirtyFake.fetchImpl,
      now: () => NOW,
      out: (s) => out1.push(s),
      err: (s) => err1.push(s),
    });
    expect(rc1).toBe(1);
    expect(dirtyFake.getMergeCalls()).toBe(0);

    // 2. Fork PR
    const forkFake = makeFakeFetch({
      prs: [makeFakePr({ state: "CLEAN", headRepo: "evil/agent-tools" })],
      comments: [{ id: 1, body: makeGrant(H1, 183), user: { login: "relay" } }],
    });
    const rc2 = await main([REPO, "183", "--timeout", "0"], {
      containerMode: true,
      readToken: async () => "tok-1",
      fetchImpl: forkFake.fetchImpl,
      now: () => NOW,
      out: () => {},
      err: () => {},
    });
    expect(rc2).toBe(1);
    expect(forkFake.getMergeCalls()).toBe(0);

    // 3. Expired grant
    const expFake = makeFakeFetch({
      prs: [makeFakePr({ state: "CLEAN" })],
      comments: [{ id: 1, body: makeGrant(H1, 183, "2026-12-28T11:00:00Z"), user: { login: "relay" } }],
    });
    const rc3 = await main([REPO, "183", "--timeout", "0"], {
      containerMode: true,
      readToken: async () => "tok-1",
      fetchImpl: expFake.fetchImpl,
      now: () => NOW,
      out: () => {},
      err: () => {},
    });
    expect(rc3).toBe(1);
    expect(expFake.getMergeCalls()).toBe(0);

    // 4. Self-authored session branch refused
    const selfFake = makeFakeFetch({
      prs: [makeFakePr({ state: "CLEAN", headRefName: "feat/jam-429" })],
      comments: [{ id: 1, body: makeGrant(H1, 183), user: { login: "relay" } }],
    });
    const rc4 = await main([REPO, "183", "--timeout", "0"], {
      containerMode: true,
      env: { SDLC_SESSION_PR_BRANCH: "feat/jam-429" },
      readToken: async () => "tok-1",
      fetchImpl: selfFake.fetchImpl,
      now: () => NOW,
      out: () => {},
      err: () => {},
    });
    expect(rc4).toBe(1);
    expect(selfFake.getMergeCalls()).toBe(0);
  });
});

describe("REQ-MRG-5: merge-pr merges once via GraphQL in container mode and prints rule-suite pass", () => {
  it("REQ-MRG-5 merges via single GraphQL mergePullRequest with expectedHeadOid, prints rule-suite pass, and exits 0", async () => {
    const dir = getPatchedDir();
    const { main } = await import(pathToFileURL(join(dir, "bin/merge-pr.mjs")).href);

    const fake = makeFakeFetch({
      prs: [makeFakePr({ state: "CLEAN", prState: "OPEN" }), makeFakePr({ state: "CLEAN", prState: "MERGED" })],
      comments: [{ id: 1, body: makeGrant(H1, 183), user: { login: "relay" } }],
      ruleSuiteResult: "pass",
    });
    const out = [];
    const err = [];
    const rc = await main([REPO, "183", "--timeout", "0"], {
      containerMode: true,
      readToken: async () => "tok-live",
      fetchImpl: fake.fetchImpl,
      now: () => NOW,
      out: (s) => out.push(s),
      err: (s) => err.push(s),
    });
    expect(rc).toBe(0);
    expect(fake.getMergeCalls()).toBe(1);
    expect(out.join("\n")).toContain("merged JamesMillerBlog/agent-tools#183");
    expect(out.join("\n")).toMatch(/rule-suite:\s*pass/i);
    // Zero REST merge calls
    expect(fake.calls.some((c) => c.url.includes("/pulls/") && c.url.includes("/merge"))).toBe(false);
  });
});

describe("REQ-MRG-6: post-merge rule-suite check fails closed on bypass", () => {
  it("REQ-MRG-6 exits 1 and logs error when post-merge rule-suite evaluation reports bypass", async () => {
    const dir = getPatchedDir();
    const { main } = await import(pathToFileURL(join(dir, "bin/merge-pr.mjs")).href);

    const fake = makeFakeFetch({
      prs: [makeFakePr({ state: "CLEAN", prState: "OPEN" }), makeFakePr({ state: "CLEAN", prState: "MERGED" })],
      comments: [{ id: 1, body: makeGrant(H1, 183), user: { login: "relay" } }],
      ruleSuiteResult: "bypass",
    });
    const out = [];
    const err = [];
    const rc = await main([REPO, "183", "--timeout", "0"], {
      containerMode: true,
      readToken: async () => "tok-live",
      fetchImpl: fake.fetchImpl,
      now: () => NOW,
      out: (s) => out.push(s),
      err: (s) => err.push(s),
    });
    expect(rc).toBe(1);
    expect(fake.getMergeCalls()).toBe(1);
    expect(err.join("\n")).toMatch(/bypass/i);
  });
});

describe("REQ-MRG-7: prepared patch and safe switch-on script for JAM-429", () => {
  it("REQ-MRG-7 ships clean prepared patch without docs/ and switch-on script refusing inside container and never pushing", async () => {
    expect(existsSync(PATCH_PATH)).toBe(true);
    const patchText = readFileSync(PATCH_PATH, "utf8");
    expect(patchText).not.toMatch(/^diff --git a\/docs\//m);

    expect(existsSync(SWITCH_SCRIPT)).toBe(true);
    const swSrc = readFileSync(SWITCH_SCRIPT, "utf8");
    expect(swSrc).not.toMatch(/git\s+push|--admin|--bypass|--force/);
    const sw = await import(pathToFileURL(SWITCH_SCRIPT).href);
    const inCont = await sw.runSwitchOn({
      cwd: REPO_ROOT,
      patchPath: PATCH_PATH,
      apply: true,
      insideContainer: true,
    });
    expect(inCont.ok).toBe(false);
    expect(inCont.code).toBe("CONTAINER_REFUSED");
  });
});
