// @ts-check
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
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
const MERGE_SHA = "d".repeat(40);
const OTHER_SHA = "e".repeat(40);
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
          mergeCommit: prState === "MERGED" ? { oid: MERGE_SHA } : null,
          author: { login: "agent-sdlc-tools", __typename: "Bot" },
          headRepository: { nameWithOwner: headRepo },
          baseRepository: { nameWithOwner: baseRepo },
          reviewThreads: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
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
  ruleSuiteAfterSha = MERGE_SHA,
  ruleSuitePolls = null,
  mergeMerged = true,
} = {}) {
  const calls = [];
  let gqlReadIdx = 0;
  let mergeCalls = 0;
  let suitePollIdx = 0;
  const suitesById = new Map();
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
                mergeCommit: mergeMerged ? { oid: MERGE_SHA } : null,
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
    if (url.includes("/contents/.sdlc/protected-paths")) {
      const raw = ".github/workflows/**\n.sdlc/**\nbin/grant-valid.mjs\n";
      return { ok: true, status: 200, json: async () => raw, text: async () => raw };
    }
    if (url.includes("/pulls/183/files")) {
      return ok([
        { filename: "src/lib/a.js", status: "modified", sha: "1".repeat(40) },
        { filename: "src/lib/b.js", status: "modified", sha: "2".repeat(40) },
      ]);
    }
    if (url.includes("/compare/")) {
      return ok({ status: "ahead", behind_by: 0 });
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
    if (url.includes("/rulesets/rule-suites?")) {
      const list = ruleSuitePolls
        ? ruleSuitePolls[Math.min(suitePollIdx++, ruleSuitePolls.length - 1)]
        : [{ id: 9001, after_sha: ruleSuiteAfterSha, result: ruleSuiteResult }];
      for (const item of list) suitesById.set(item.id, item);
      return ok(list.map(({ id, after_sha }) => ({ id, after_sha })));
    }
    const detailMatch = /\/rulesets\/rule-suites\/(\d+)$/.exec(url);
    if (detailMatch) {
      const id = Number(detailMatch[1]);
      const item = suitesById.get(id) ?? {
        id,
        after_sha: ruleSuiteAfterSha,
        result: ruleSuiteResult,
      };
      return ok({
        id: item.id,
        after_sha: item.after_sha,
        result: item.result,
        rule_evaluations:
          item.result === "pass"
            ? [{ rule_type: "required_status_checks", result: "pass" }]
            : [
                {
                  rule_type: "required_status_checks",
                  result: item.result,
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

    const tmp = mkdtempSync(join(tmpdir(), "jam429-shim-"));
    cleanups.push(tmp);
    const fakeRealGh = join(tmp, "fake-gh");
    writeFileSync(fakeRealGh, "#!/bin/sh\nprintf 'STUB_GH:%s\\n' \"$*\"\n", { mode: 0o755 });
    const testShim = join(tmp, "gh-shim");
    writeFileSync(testShim, shimSrc.replaceAll("/usr/local/lib/gh/gh", fakeRealGh), { mode: 0o755 });
    chmodSync(testShim, 0o755);

    const runShim = (args) => spawnSync(testShim, args, { encoding: "utf8" });

    expect(
      runShim(["api", "graphql", "-f", "query=query($o:String!){viewer{login}}", "-f", "o=x"]).status,
    ).toBe(0);
    expect(runShim(["api", "repos/JamesMillerBlog/agent-tools/rules/branches/main"]).status).toBe(0);

    expect(
      runShim(["api", "graphql", "-f", "query=mutation{mergePullRequest(input:{}){clientMutationId}}"]).status,
    ).toBe(2);
    expect(runShim(["pr", "merge", "183", "--squash"]).status).toBe(2);
    expect(runShim(["workflow", "run", "grant-valid.yml"]).status).toBe(2);
    expect(runShim(["api", "-X", "PUT", "repos/JamesMillerBlog/agent-tools/pulls/183/merge"]).status).toBe(2);
    expect(runShim(["api", "graphql", "--input", "/tmp/x"]).status).toBe(2);

    const mergeSrc = readFileSync(join(dir, "bin/merge-pr.mjs"), "utf8");
    expect(mergeSrc).not.toContain("/usr/local/lib/gh/gh");
  });
});

describe("REQ-MRG-2: container-merge read transport enforces closed allowlist and fresh /run/sdlc/token", () => {
  it("REQ-MRG-2 reads token fresh per call, permits only pure GraphQL query and allowlisted GET REST, and handles comment/CR/string edge cases", async () => {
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
      'query=query($owner:String!){repository(owner:$owner,name:"a"){id}}',
      "-f",
      "owner=JamesMillerBlog",
    ]);
    expect(qRes.code).toBe(0);

    const restRes = await transport(["api", `repos/${REPO}/rules/branches/main`]);
    expect(restRes.code).toBe(0);
    expect(seenAuth).toEqual(["Bearer tok-1", "Bearer tok-2"]);

    // GraphQL lexer edge cases: quote in # comment hiding mutation, CR-terminated comment, and benign string/comment
    expect(
      mod.isPureGraphQLQuery(
        'query { viewer { login } }\n# "unclosed quote in comment\nmutation { mergePullRequest(input: {}) { clientMutationId } }\n# "',
      ),
    ).toBe(false);
    expect(
      mod.isPureGraphQLQuery(
        "query { viewer { login } }\r# CR comment\rmutation { mergePullRequest(input: {}) { clientMutationId } }",
      ),
    ).toBe(false);
    expect(
      mod.isPureGraphQLQuery(
        'query { # mention mutation in comment\n  search(query: "mutation", type: ISSUE, first: 1) { issueCount } }',
      ),
    ).toBe(true);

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
  it("REQ-MRG-3 issues exactly one GraphQL mergePullRequest mutation pinned to expectedHeadOid and fails closed on bad OID or merged=false", async () => {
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
    expect(res.mergeCommitOid).toBe(MERGE_SHA);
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

    const unmergedFake = makeFakeFetch({ prs: [], mergeMerged: false });
    await expect(
      mod.mergePullRequestViaGraphQL({
        pullRequestId: "PR_kwDO_jam429",
        expectedHeadOid: H1,
        mergeMethod: "SQUASH",
        readToken: async () => "tok-merge",
        fetchImpl: unmergedFake.fetchImpl,
      }),
    ).rejects.toThrow(/merged=false/);
  });
});

describe("REQ-MRG-4: merge-pr refuses unsafe states in container mode with zero merge calls", () => {
  it("REQ-MRG-4 refuses non-CLEAN, fork PR, expired/missing grant, and self-authored session branch with zero merges", async () => {
    const dir = getPatchedDir();
    const { main } = await import(pathToFileURL(join(dir, "bin/merge-pr.mjs")).href);

    const dirtyFake = makeFakeFetch({
      prs: [makeFakePr({ state: "DIRTY" })],
      comments: [{ id: 1, body: makeGrant(H1, 183), user: { login: "relay" } }],
    });
    expect(
      await main([REPO, "183", "--timeout", "0"], {
        containerMode: true,
        readToken: async () => "tok-1",
        fetchImpl: dirtyFake.fetchImpl,
        now: () => NOW,
        sleep: async () => {},
        out: () => {},
        err: () => {},
      }),
    ).toBe(1);
    expect(dirtyFake.getMergeCalls()).toBe(0);

    const forkFake = makeFakeFetch({
      prs: [makeFakePr({ state: "CLEAN", headRepo: "evil/agent-tools" })],
      comments: [{ id: 1, body: makeGrant(H1, 183), user: { login: "relay" } }],
    });
    expect(
      await main([REPO, "183", "--timeout", "0"], {
        containerMode: true,
        readToken: async () => "tok-1",
        fetchImpl: forkFake.fetchImpl,
        now: () => NOW,
        sleep: async () => {},
        out: () => {},
        err: () => {},
      }),
    ).toBe(1);
    expect(forkFake.getMergeCalls()).toBe(0);

    const expFake = makeFakeFetch({
      prs: [makeFakePr({ state: "CLEAN" })],
      comments: [{ id: 1, body: makeGrant(H1, 183, "2026-12-28T11:00:00Z"), user: { login: "relay" } }],
    });
    expect(
      await main([REPO, "183", "--timeout", "0"], {
        containerMode: true,
        readToken: async () => "tok-1",
        fetchImpl: expFake.fetchImpl,
        now: () => NOW,
        sleep: async () => {},
        out: () => {},
        err: () => {},
      }),
    ).toBe(1);
    expect(expFake.getMergeCalls()).toBe(0);

    const selfFake = makeFakeFetch({
      prs: [makeFakePr({ state: "CLEAN", headRefName: "feat/jam-429" })],
      comments: [{ id: 1, body: makeGrant(H1, 183), user: { login: "relay" } }],
    });
    expect(
      await main([REPO, "183", "--timeout", "0"], {
        containerMode: true,
        env: { SDLC_SESSION_PR_BRANCH: "feat/jam-429" },
        readToken: async () => "tok-1",
        fetchImpl: selfFake.fetchImpl,
        now: () => NOW,
        sleep: async () => {},
        out: () => {},
        err: () => {},
      }),
    ).toBe(1);
    expect(selfFake.getMergeCalls()).toBe(0);
  });
});

describe("REQ-MRG-5: merge-pr merges once via GraphQL and verifies matching-SHA rule-suite pass", () => {
  it("REQ-MRG-5 merges via single GraphQL mergePullRequest with expectedHeadOid, retries until matching after_sha rule-suite passes, prints rule-suite: pass, and exits 0", async () => {
    const dir = getPatchedDir();
    const { main } = await import(pathToFileURL(join(dir, "bin/merge-pr.mjs")).href);

    const fake = makeFakeFetch({
      prs: [makeFakePr({ state: "CLEAN", prState: "OPEN" }), makeFakePr({ state: "CLEAN", prState: "MERGED" })],
      comments: [{ id: 1, body: makeGrant(H1, 183), user: { login: "relay" } }],
      ruleSuitePolls: [
        [{ id: 9000, after_sha: OTHER_SHA, result: "pass" }],
        [
          { id: 9001, after_sha: MERGE_SHA, result: "pass" },
          { id: 9000, after_sha: OTHER_SHA, result: "pass" },
        ],
      ],
    });
    const out = [];
    const err = [];
    const rc = await main([REPO, "183", "--timeout", "0"], {
      containerMode: true,
      readToken: async () => "tok-live",
      fetchImpl: fake.fetchImpl,
      now: () => NOW,
      sleep: async () => {},
      out: (s) => out.push(s),
      err: (s) => err.push(s),
    });
    expect(rc).toBe(0);
    expect(fake.getMergeCalls()).toBe(1);
    expect(out.join("\n")).toContain("merged JamesMillerBlog/agent-tools#183");
    expect(out.join("\n")).toMatch(/rule-suite:\s*pass/i);
    expect(fake.calls.some((c) => c.url.endsWith("/rulesets/rule-suites/9001"))).toBe(true);
    expect(fake.calls.some((c) => c.url.includes("/pulls/") && c.url.includes("/merge"))).toBe(false);
  });
});

describe("REQ-MRG-6: post-merge rule-suite check requires matching after_sha and fails closed on mismatch or bypass", () => {
  it("REQ-MRG-6 exits 1 without printing rule-suite: pass when only another sha matches, and exits 1 on matching-sha bypass", async () => {
    const dir = getPatchedDir();
    const { main } = await import(pathToFileURL(join(dir, "bin/merge-pr.mjs")).href);

    // 1. Mismatched after_sha (other commit's pass suite must never satisfy this merge)
    const mismatchFake = makeFakeFetch({
      prs: [makeFakePr({ state: "CLEAN", prState: "OPEN" }), makeFakePr({ state: "CLEAN", prState: "MERGED" })],
      comments: [{ id: 1, body: makeGrant(H1, 183), user: { login: "relay" } }],
      ruleSuiteAfterSha: OTHER_SHA,
      ruleSuiteResult: "pass",
    });
    const outM = [];
    const errM = [];
    const rcM = await main([REPO, "183", "--timeout", "0"], {
      containerMode: true,
      readToken: async () => "tok-live",
      fetchImpl: mismatchFake.fetchImpl,
      now: () => NOW,
      sleep: async () => {},
      out: (s) => outM.push(s),
      err: (s) => errM.push(s),
    });
    expect(rcM).toBe(1);
    expect(mismatchFake.getMergeCalls()).toBe(1);
    expect(outM.join("\n")).not.toMatch(/rule-suite:\s*pass/i);
    expect(errM.join("\n")).toMatch(/no matching rule-suite/i);

    // 2. Matching after_sha with bypass
    const bypassFake = makeFakeFetch({
      prs: [makeFakePr({ state: "CLEAN", prState: "OPEN" }), makeFakePr({ state: "CLEAN", prState: "MERGED" })],
      comments: [{ id: 1, body: makeGrant(H1, 183), user: { login: "relay" } }],
      ruleSuiteAfterSha: MERGE_SHA,
      ruleSuiteResult: "bypass",
    });
    const outB = [];
    const errB = [];
    const rcB = await main([REPO, "183", "--timeout", "0"], {
      containerMode: true,
      readToken: async () => "tok-live",
      fetchImpl: bypassFake.fetchImpl,
      now: () => NOW,
      sleep: async () => {},
      out: (s) => outB.push(s),
      err: (s) => errB.push(s),
    });
    expect(rcB).toBe(1);
    expect(bypassFake.getMergeCalls()).toBe(1);
    expect(errB.join("\n")).toMatch(/bypass/i);
  });
});

describe("REQ-MRG-7: prepared patch and safe switch-on script for JAM-429", () => {
  it("REQ-MRG-7 enforces docs-rename/quoted-header refusal, CLI arg errors, malformed sha256 rejection, and applying captured patch bytes", async () => {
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

    // CLI argument errors before any patch check
    for (const badArgs of [
      ["--patch"],
      ["--patch", "--apply"],
      ["--expected-sha256"],
      ["--expected-sha256", "--apply"],
    ]) {
      const cli = spawnSync(process.execPath, [SWITCH_SCRIPT, ...badArgs], {
        cwd: REPO_ROOT,
        encoding: "utf8",
      });
      expect(cli.status, badArgs.join(" ")).toBe(2);
    }

    // Temp git repo for docs-rename, quoted header, malformed sha256, and captured-bytes checks
    const tmpRepo = mkdtempSync(join(tmpdir(), "jam429-sw-"));
    cleanups.push(tmpRepo);
    execFileSync("git", ["init", "-q"], { cwd: tmpRepo });
    writeFileSync(join(tmpRepo, "README.md"), "hello\n");

    const renamePatch = join(tmpRepo, "rename-docs.patch");
    writeFileSync(
      renamePatch,
      "diff --git a/README.md b/docs/x.md\nsimilarity index 100%\nrename from README.md\nrename to docs/x.md\n",
    );
    const rRename = await sw.runSwitchOn({
      cwd: tmpRepo,
      patchPath: renamePatch,
      apply: false,
      insideContainer: false,
    });
    expect(rRename.ok).toBe(false);
    expect(rRename.code).toBe("DOCS_NOT_ALLOWED");

    const quotedPatch = join(tmpRepo, "quoted-docs.patch");
    writeFileSync(
      quotedPatch,
      'diff --git "a/docs/quoted.md" "b/docs/quoted.md"\nnew file mode 100644\n--- /dev/null\n+++ "b/docs/quoted.md"\n@@ -0,0 +1 @@\n+hi\n',
    );
    const rQuoted = await sw.runSwitchOn({
      cwd: tmpRepo,
      patchPath: quotedPatch,
      apply: false,
      insideContainer: false,
    });
    expect(rQuoted.ok).toBe(false);
    expect(rQuoted.code).toBe("DOCS_NOT_ALLOWED");

    const okPatch = join(tmpRepo, "ok.patch");
    const okBytes =
      "diff --git a/README.md b/README.md\n--- a/README.md\n+++ b/README.md\n@@ -1 +1 @@\n-hello\n+world\n";
    writeFileSync(okPatch, okBytes);
    const badSha = await sw.runSwitchOn({
      cwd: tmpRepo,
      patchPath: okPatch,
      expectedSha256: "not-a-valid-sha256",
      apply: false,
      insideContainer: false,
    });
    expect(badSha.ok).toBe(false);
    expect(badSha.code).toMatch(/SHA256|INVALID/i);

    // Must apply from captured patchBytes (stdin), not re-reading the file path
    expect(swSrc).toMatch(/input:\s*patchBytes/);
  });

  it("allows safely encoded slash-containing base refs in compare endpoints while rejecting traversal", async () => {
    const { isAllowedReadEndpoint } = await import("../src/lib/container-merge.js");
    const { checkBranchUpToDate } = await import("../bin/merge-pr.mjs");

    expect(isAllowedReadEndpoint(`repos/${REPO}/compare/main...${H1}`)).toBe(true);
    expect(isAllowedReadEndpoint(`repos/${REPO}/compare/release%2Fv1...${H1}`)).toBe(true);
    expect(isAllowedReadEndpoint(`repos/${REPO}/compare/release%2Fv1.2%2Fpatch...${H1}`)).toBe(true);
    expect(isAllowedReadEndpoint(`repos/${REPO}/compare/release%2Fv1%2Bhotfix...${H1}`)).toBe(true);
    expect(isAllowedReadEndpoint(`repos/${REPO}/compare/release%2F%23v1...${H1}`)).toBe(true);
    expect(isAllowedReadEndpoint(`repos/${REPO}/compare/release.%2Fv1...${H1}`)).toBe(true);

    expect(isAllowedReadEndpoint(`repos/${REPO}/compare/release/v1...${H1}`)).toBe(false);
    expect(isAllowedReadEndpoint(`repos/${REPO}/compare/release%2F..%2Fv1...${H1}`)).toBe(false);
    expect(isAllowedReadEndpoint(`repos/${REPO}/compare/..%2Fv1...${H1}`)).toBe(false);
    expect(isAllowedReadEndpoint(`repos/${REPO}/compare/%2e%2e%2Fv1...${H1}`)).toBe(false);
    expect(isAllowedReadEndpoint(`repos/${REPO}/compare/a%2F%2Fb...${H1}`)).toBe(false);
    expect(isAllowedReadEndpoint(`repos/${REPO}/compare/%2Fb...${H1}`)).toBe(false);
    expect(isAllowedReadEndpoint(`repos/${REPO}/compare/a%2F...${H1}`)).toBe(false);
    expect(isAllowedReadEndpoint(`repos/${REPO}/compare/a..b...${H1}`)).toBe(false);
    expect(isAllowedReadEndpoint(`repos/${REPO}/compare/release%ZZ...${H1}`)).toBe(false);
    expect(isAllowedReadEndpoint(`repos/${REPO}/compare/release%20v1...${H1}`)).toBe(false);
    expect(isAllowedReadEndpoint(`repos/${REPO}/compare/release%5Cv1...${H1}`)).toBe(false);
    expect(isAllowedReadEndpoint(`repos/${REPO}/compare/release%2F.hidden...${H1}`)).toBe(false);
    expect(isAllowedReadEndpoint(`repos/${REPO}/compare/release%2Fv1.lock...${H1}`)).toBe(false);
    expect(isAllowedReadEndpoint(`repos/${REPO}/compare/release.lock%2Fv1...${H1}`)).toBe(false);
    expect(isAllowedReadEndpoint(`repos/${REPO}/compare/release%2Fv1....${H1}`)).toBe(false);
    expect(isAllowedReadEndpoint(`repos/${REPO}/compare/release%40%7B0%7D...${H1}`)).toBe(false);

    const seen = [];
    const res = await checkBranchUpToDate({
      gh: async (args) => {
        seen.push(args);
        return { code: 0, stdout: JSON.stringify({ status: "ahead", behind_by: 0 }), stderr: "" };
      },
      repo: REPO,
      pr: { number: 210, baseRefName: "release/v1", mergeable: "MERGEABLE", mergeStateStatus: "CLEAN" },
      head: H1,
    });
    expect(res).toEqual({ ok: true });
    expect(seen).toEqual([["api", `repos/${REPO}/compare/release%2Fv1...${H1}`]]);
  });
});
