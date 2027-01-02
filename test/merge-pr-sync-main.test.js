// @ts-check
import { readFileSync, readdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { main as mergePrMain } from "../bin/merge-pr.mjs";
import { main as grantRequestMain } from "../bin/grant-request.mjs";
import { run as runPr } from "../src/commands/pr.js";
import {
  createContainerMergeTransport,
  isAllowedReadEndpoint,
} from "../src/lib/container-merge.js";
import { resolveTrustedTicket } from "../src/lib/contract-binding.js";
import { encodeGrant, verifyGrant } from "../src/lib/grant.js";
import { makeAuthenticator } from "./fixtures/soft-authenticator.js";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const TOOLS = "JamesMillerBlog/agent-tools";
const BLOG = "JamesMillerBlog/blog";
const TICKET = "JAM-459";
const BRANCH = `sdlc/${TICKET}/sync-main`;
const H1 = "a".repeat(40);
const H2 = "b".repeat(40);
const H3 = "c".repeat(40);
const H_UNPROVEN = "f".repeat(40);
const MAIN_1 = "1".repeat(40);
const MAIN_2 = "2".repeat(40);
const MERGE_SHA = "e".repeat(40);
const NOW = Date.parse("2027-01-01T12:00:00Z");
const EXP = "2027-01-01T14:00:00Z";
const PR_PROSE_SUMMARY = "Adds contained sync-main flow with ticket trailer and fresh proofs.";
const PR_PROSE_VERIFICATION = "All offline vitest checks pass with exit 0.";
const PR_PROSE_RISKS = "Fail-closed guards block conflicts and ungranted merges.";
const BODY = `## Summary\n${PR_PROSE_SUMMARY}\n\n## Verification\n${PR_PROSE_VERIFICATION}\n\n## Risks\n${PR_PROSE_RISKS}\n\n<!-- sdlc:pr v1 -->\nOld managed block\n<!-- /sdlc:pr -->\n`;

const auth = makeAuthenticator({
  rpId: "grants.example",
  origin: "https://grants.example",
  credentialId: "cred-jam459",
});

const cleanups = [];
afterAll(() => {
  for (const dir of cleanups) rmSync(dir, { recursive: true, force: true });
});

function makeGrant(repo, pr, sha, exp = EXP) {
  return encodeGrant(auth.assert({ entries: [{ repo, pr, sha }], exp }));
}

function makeContractFile(dir) {
  const contractObj = {
    v: 1,
    requirements: [
      {
        id: "REQ-SYNC-1",
        claim: "Contained sync-main merges origin/main with single Ticket trailer and re-runs proofs.",
        check: ["node", "-e", "process.exit(0)"],
      },
      {
        id: "REQ-SYNC-2",
        claim: "Bounded retries and fail-closed guards protect sync-main.",
        check: ["node", "-e", "process.exit(0)"],
      },
    ],
    "allowed-files": ["src/lib/pr-sync-main.js"],
    plannerTests: [{ path: "test/merge-pr-sync-main.test.js", sha256: "f".repeat(64) }],
  };
  const p = join(dir, "contract.md");
  writeFileSync(
    p,
    `Contract for ${TICKET}.\n\n## Proof contract\n\n\`\`\`json\n${JSON.stringify(contractObj, null, 2)}\n\`\`\`\n`,
    "utf8",
  );
  return { path: p, contractObj };
}

function makeCheck(name, conclusion = "SUCCESS", status = "COMPLETED", required = true) {
  return {
    __typename: "CheckRun",
    name,
    status,
    conclusion,
    completedAt: status === "COMPLETED" ? "2027-01-01T11:55:00Z" : null,
    startedAt: "2027-01-01T11:50:00Z",
    isRequired: required,
    checkSuite: { app: { databaseId: 15368 } },
  };
}

function makePr({
  repo = TOOLS,
  number = 205,
  state = "CLEAN",
  prState = "OPEN",
  mergeable = "MERGEABLE",
  head = H1,
  baseRefName = "main",
  headRefName = BRANCH,
  headRepo = repo,
  baseRepo = repo,
  checks = [makeCheck("test"), makeCheck("sdlc / grant-valid")],
} = {}) {
  return {
    data: {
      repository: {
        pullRequest: {
          id: `PR_kwDO_${number}`,
          number,
          state: prState,
          isDraft: false,
          body: BODY,
          mergeable,
          mergeStateStatus: state,
          changedFiles: 1,
          headRefOid: head,
          headRefName,
          baseRefName,
          baseRefOid: MAIN_1,
          mergeCommit: prState === "MERGED" ? { oid: MERGE_SHA } : null,
          author: { login: "agent-sdlc-tools", __typename: "Bot" },
          headRepository: { nameWithOwner: headRepo },
          baseRepository: { nameWithOwner: baseRepo },
          reviewThreads: {
            pageInfo: { hasNextPage: false, endCursor: null },
            nodes: [],
          },
          commits: {
            nodes: [
              {
                commit: {
                  oid: head,
                  statusCheckRollup: { contexts: { nodes: checks } },
                },
              },
            ],
          },
        },
      },
    },
  };
}

function makeContainerFetch({
  repo = TOOLS,
  number = 205,
  prs = [],
  compares = [{ status: "ahead", behind_by: 0 }],
  comments = [],
  ruleSuiteAfterSha = MERGE_SHA,
  ruleSuiteResult = "pass",
} = {}) {
  const calls = [];
  let prIdx = 0;
  let cmpIdx = 0;
  let mergeCalls = 0;
  let updateBranchCalls = 0;

  const fetchImpl = async (url, init = {}) => {
    const method = init.method || "GET";
    const body = init.body ? JSON.parse(String(init.body)) : null;
    calls.push({ url, method, body, auth: init.headers?.Authorization });
    const resp = (payload, status = 200) => ({
      ok: status >= 200 && status < 300,
      status,
      json: async () => payload,
      text: async () => (typeof payload === "string" ? payload : JSON.stringify(payload)),
    });

    if (url.includes("/update-branch")) {
      updateBranchCalls++;
      return resp({ message: "forbidden in merge-pr" }, 403);
    }
    if (url === "https://api.github.com/graphql" && method === "POST") {
      if (String(body?.query || "").includes("mergePullRequest")) {
        mergeCalls++;
        return resp({
          data: {
            mergePullRequest: {
              pullRequest: {
                merged: true,
                state: "MERGED",
                mergeCommit: { oid: MERGE_SHA },
              },
            },
          },
        });
      }
      return resp(prs[Math.min(prIdx++, prs.length - 1)]);
    }
    if (url.includes(`/repos/${repo}/compare/`)) {
      const c = compares[Math.min(cmpIdx++, compares.length - 1)];
      if (c instanceof Error) throw c;
      if (typeof c.httpStatus === "number") return resp(c.body ?? { message: "err" }, c.httpStatus);
      return resp(c);
    }
    if (url.includes("/contents/rules/grant-credential.json")) return resp(auth.credential);
    if (url.includes("/contents/.sdlc/protected-paths")) {
      return resp(".github/workflows/**\n.sdlc/**\nbin/merge-pr.mjs\n");
    }
    if (url.includes(`/pulls/${number}/files`)) {
      return resp([{ filename: "src/lib/a.js", status: "modified", sha: "1".repeat(40) }]);
    }
    if (url.includes(`/issues/${number}/comments`)) return resp(comments);
    if (url.includes("/commits/") && url.includes("/check-runs")) {
      const shaMatch = /\/commits\/([0-9a-f]{40})\/check-runs/.exec(url);
      const sha = shaMatch ? shaMatch[1] : H1;
      if (url.includes("contract-gate-enrolled")) {
        return resp({
          check_runs: [
            {
              id: 202,
              name: "contract-gate-enrolled",
              status: "completed",
              conclusion: "success",
              completed_at: "2027-01-01T11:56:00Z",
              app: { id: 15368 },
            },
          ],
        });
      }
      return resp({
        check_runs: [
          {
            id: 201,
            name: "sdlc / grant-valid",
            status: "completed",
            conclusion: "success",
            completed_at: "2027-01-01T11:56:00Z",
            external_id: `grant-valid:${number}:${sha}`,
            app: { id: 15368 },
          },
        ],
      });
    }
    if (url.includes("/rules/branches/main")) {
      return resp([
        {
          type: "required_status_checks",
          parameters: {
            required_status_checks: [{ context: "test" }, { context: "sdlc / grant-valid" }],
          },
        },
      ]);
    }
    if (url.includes("/commits?sha=main")) return resp([]);
    if (url.includes("/rulesets/rule-suites?")) {
      return resp([{ id: 7001, after_sha: ruleSuiteAfterSha }]);
    }
    if (url.includes("/rulesets/rule-suites/7001")) {
      return resp({
        id: 7001,
        after_sha: ruleSuiteAfterSha,
        result: ruleSuiteResult,
        rule_evaluations: [{ rule_type: "required_status_checks", result: ruleSuiteResult }],
      });
    }
    return resp({ message: `unmocked ${method} ${url}` }, 404);
  };

  return {
    fetchImpl,
    calls,
    getMergeCalls: () => mergeCalls,
    getUpdateBranchCalls: () => updateBranchCalls,
  };
}

function makeSyncFixture({
  repo = TOOLS,
  number = 205,
  branch = BRANCH,
  head = H1,
  mergedHeads = [H2, H3],
  upToDate = false,
  conflict = false,
  pushRace = false,
  pushTransportAccepted = false,
  reconcileFetchFails = false,
  postPushRemoteHead = null,
  concurrentBodyEdit = null,
  mutateHeadDuringProofs = null,
  dirtyAfterProofs = false,
  mainMovesDuringProofs = 0,
  proofFailReq = null,
  forkPr = false,
  missingAttest = false,
  missingToken = false,
  proofContextHash = null,
} = {}) {
  const dir = mkdtempSync(join(tmpdir(), "sync-main-"));
  cleanups.push(dir);
  const { path: contractPath } = makeContractFile(dir);

  const gitCalls = [];
  const apiCalls = [];
  const proofCalls = [];
  const privacyCalls = [];
  let remoteHead = head;
  let remoteBody = BODY;
  let localHead = head;
  let isDirty = false;
  let pushed = false;
  let commitMsg = `Initial commit\n\nTicket: ${TICKET}\n`;
  let mergeIdx = 0;
  let postProofChecks = 0;
  let lastFetchRef = "";
  let patchedBody = null;
  let failReconcileNext = false;

  const git = vi.fn(async (args) => {
    gitCalls.push(args);
    if (args[0] === "remote" && args[1] === "get-url") {
      return `https://github.com/${repo}.git`;
    }
    if (args[0] === "fetch") {
      lastFetchRef = args[args.length - 1];
      if (failReconcileNext && lastFetchRef === branch) {
        failReconcileNext = false;
        throw Object.assign(new Error("transient network error during reconcile fetch"), { code: 128 });
      }
      return "";
    }
    if (args[0] === "rev-parse") {
      const target = args[args.length - 1];
      if (target === "FETCH_HEAD") return lastFetchRef === branch ? remoteHead : MAIN_1;
      if (target === "HEAD") return localHead;
      if (target.includes("main")) return MAIN_1;
      return localHead;
    }
    if (args[0] === "status") {
      return isDirty ? " M src/lib/pr-sync-main.js\n" : "";
    }
    if (args[0] === "for-each-ref") {
      return localHead;
    }
    if (args[0] === "checkout") {
      localHead = remoteHead;
      return "";
    }
    if (args[0] === "reset") {
      const target = args[args.length - 1];
      localHead = /^[0-9a-f]{40}$/.test(target) ? target : remoteHead;
      return "";
    }
    if (args[0] === "merge-base" && args.includes("--is-ancestor")) {
      const a = args[args.length - 2];
      const b = args[args.length - 1];
      // Ancestor check for localBranchHead vs expectedHead
      if (/^[0-9a-f]{40}$/.test(a) && /^[0-9a-f]{40}$/.test(b)) {
        if (a === b || (a === head && mergedHeads.includes(b))) return "";
        throw Object.assign(new Error("local branch has unpublished commits"), { code: 1 });
      }
      if (upToDate || (pushed && localHead === remoteHead)) return "";
      if (localHead === head) {
        throw Object.assign(new Error("not ancestor"), { code: 1 });
      }
      postProofChecks++;
      if (postProofChecks <= mainMovesDuringProofs) {
        throw Object.assign(new Error("main moved during proof run"), { code: 1 });
      }
      return "";
    }
    if (args.includes("merge") && !args.includes("--abort")) {
      if (conflict) throw Object.assign(new Error("CONFLICT (content)"), { code: 1 });
      const mIdx = args.indexOf("-m");
      commitMsg = mIdx >= 0 ? args[mIdx + 1] : "";
      localHead = mergedHeads[Math.min(mergeIdx++, mergedHeads.length - 1)];
      return "";
    }
    if (args.includes("merge") && args.includes("--abort")) {
      return "";
    }
    if (args[0] === "log" && args.includes("--format=%B")) {
      return commitMsg;
    }
    if (args[0] === "push") {
      const refspec = args[args.length - 1] ?? "";
      const colonIdx = refspec.indexOf(":");
      const srcRef = colonIdx >= 0 ? refspec.slice(0, colonIdx) : refspec;
      const pushedSha = /^[0-9a-f]{40}$/.test(srcRef) ? srcRef : localHead;
      if (pushTransportAccepted) {
        // Remote accepted push, but client hit transport error
        remoteHead = pushedSha;
        pushed = true;
        if (reconcileFetchFails) failReconcileNext = true;
        throw Object.assign(new Error("fatal: unable to read push response (transport error)"), { code: 128 });
      }
      if (pushRace) throw Object.assign(new Error("rejected non-fast-forward"), { code: 1 });
      remoteHead = postPushRemoteHead ?? pushedSha;
      pushed = true;
      return "";
    }
    return "";
  });

  const fetchImpl = vi.fn(async (url, init = {}) => {
    const method = init.method || "GET";
    const path = new URL(String(url)).pathname;
    const body = init.body ? JSON.parse(String(init.body)) : null;
    apiCalls.push({ method, path, body });
    const ok = (payload, status = 200) =>
      new Response(JSON.stringify(payload), {
        status,
        headers: { "Content-Type": "application/json" },
      });

    if (method === "GET" && path === `/repos/${repo}/pulls/${number}`) {
      return ok({
        number,
        state: "open",
        draft: false,
        html_url: `https://github.com/${repo}/pull/${number}`,
        body: remoteBody,
        head: {
          sha: remoteHead,
          ref: branch,
          repo: { full_name: forkPr ? "evil/fork" : repo },
        },
        base: { sha: MAIN_1, ref: "main", repo: { full_name: repo } },
      });
    }
    if (method === "PATCH" && path === `/repos/${repo}/pulls/${number}`) {
      patchedBody = body?.body ?? null;
      remoteBody = patchedBody ?? remoteBody;
      return ok({ number, body: patchedBody });
    }
    // Proof branch upload routes (sdlc-proofs Git Data API used by uploadProofs)
    if (method === "GET" && path === `/repos/${repo}/git/ref/heads/sdlc-proofs`) {
      return ok({ object: { sha: MAIN_2 } });
    }
    if (method === "GET" && path.startsWith(`/repos/${repo}/git/commits/`)) {
      return ok({ tree: { sha: "3".repeat(40) } });
    }
    if (method === "POST" && path === `/repos/${repo}/git/blobs`) {
      return ok({ sha: "4".repeat(40) }, 201);
    }
    if (method === "GET" && path.startsWith(`/repos/${repo}/git/trees/`)) {
      return ok({ tree: [], truncated: false });
    }
    if (method === "POST" && path === `/repos/${repo}/git/trees`) {
      return ok({ sha: "5".repeat(40) }, 201);
    }
    if (method === "POST" && path === `/repos/${repo}/git/commits`) {
      return ok({ sha: "6".repeat(40) }, 201);
    }
    if (method === "PATCH" && path === `/repos/${repo}/git/refs/heads/sdlc-proofs`) {
      return ok({ object: { sha: "6".repeat(40) } });
    }
    return ok({ message: `unmocked ${method} ${path}` }, 404);
  });

  const runProof = vi.fn(async ({ req, head: proofHead }) => {
    proofCalls.push({ req: req.id, head: proofHead });
    if (concurrentBodyEdit && req.id === "REQ-SYNC-1") {
      remoteBody = concurrentBodyEdit;
    }
    if (mutateHeadDuringProofs && req.id === "REQ-SYNC-2") {
      localHead = mutateHeadDuringProofs;
    }
    if (dirtyAfterProofs && req.id === "REQ-SYNC-2") {
      isDirty = true;
    }
    if (proofFailReq && req.id === proofFailReq) {
      return { ok: false, message: `proof ${req.id} failed` };
    }
    const proofFile = join(dir, `${req.id}-${proofHead.slice(0, 7)}.md`);
    writeFileSync(proofFile, `Proof for ${req.id} at ${proofHead}\n`, "utf8");
    return { ok: true, path: proofFile };
  });

  const readAttestFile = vi.fn(async (p) => {
    if (String(p).includes("proof-context.json")) {
      if (proofContextHash) {
        return JSON.stringify({ contract: { ticket: TICKET, hash: proofContextHash } });
      }
      throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    }
    if (missingAttest) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    return "stub-attest";
  });

  const buildAttestation = vi.fn(async (attRepo, attHead) => {
    if (missingAttest) return null;
    return `<!-- sdlc:attestation repo=${attRepo} head=${attHead} -->\nAttested head: \`${attHead}\``;
  });

  const privacy = vi.fn(async (_ctx, input) => {
    privacyCalls.push(input);
  });

  const context = {
    cwd: dir,
    env: missingToken ? { GH_TOKEN: "ghp_HOST_TOKEN_MUST_BE_IGNORED" } : {},
    json: true,
    stdout: vi.fn(),
    stderr: vi.fn(),
  };

  const deps = {
    git,
    fetchImpl,
    readTokenFile: missingToken
      ? async () => {
          throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
        }
      : async () => "synthetic-container-app-token",
    readAttestFile,
    buildAttestation,
    runProof,
    privacy,
    now: () => NOW,
  };

  return {
    dir,
    contractPath,
    gitCalls,
    apiCalls,
    proofCalls,
    privacyCalls,
    getLocalHead: () => localHead,
    getRemoteHead: () => remoteHead,
    getPatchedBody: () => patchedBody,
    getCommitMsg: () => commitMsg,
    invoke: (extraArgs = []) =>
      runPr(["sync-main", String(number), "--contract", contractPath, ...extraArgs], context, deps),
  };
}

function postLoopback(port, path, body) {
  return new Promise((resolvePromise, rejectPromise) => {
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        method: "POST",
        path,
        headers: {
          Origin: `http://127.0.0.1:${port}`,
          "Content-Type": "text/plain",
          "Content-Length": Buffer.byteLength(body),
        },
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () =>
          resolvePromise({ status: res.statusCode, text: Buffer.concat(chunks).toString("utf8") }),
        );
      },
    );
    req.on("error", rejectPromise);
    req.end(body);
  });
}

describe("REQ-SYNC-1: sdlc pr sync-main merges origin/main inside container with Ticket trailer, fresh proofs, attestation, and exact-SHA non-force push", () => {
  it("REQ-SYNC-1 syncs behind PRs for agent-tools and blog pushing exact proven SHA, scanning origin/main..newHead, refetching latest PR body before PATCH, and no-oping when up to date", async () => {
    const updatedSummary = "Updated human summary added while proofs were running.";
    const editedBody = `## Summary\n${updatedSummary}\n\n## Verification\n${PR_PROSE_VERIFICATION}\n\n## Risks\n${PR_PROSE_RISKS}\n\n<!-- sdlc:pr v1 -->\nOld managed block\n<!-- /sdlc:pr -->\n`;

    for (const repo of [TOOLS, BLOG]) {
      const f = makeSyncFixture({ repo, concurrentBodyEdit: editedBody });
      const res = await f.invoke();
      expect(res.exitCode, JSON.stringify(res)).toBe(0);
      expect(res.data.status).toBe("UPDATED");
      expect(res.data.prevHead).toBe(H1);
      expect(res.data.head).toBe(H2);
      expect(res.data.attested).toBe(true);

      // Bot attribution + --no-ff + single Ticket: JAM-459 trailer passing resolveTrustedTicket
      const mergeCall = f.gitCalls.find((c) => c.includes("merge") && !c.includes("--abort"));
      expect(mergeCall).toBeTruthy();
      expect(mergeCall.join(" ")).toContain("user.name=agent-sdlc-tools[bot]");
      expect(mergeCall.join(" ")).toContain("user.email=agent-sdlc-tools[bot]@users.noreply.github.com");
      expect(mergeCall).toContain("--no-ff");
      const msg = f.getCommitMsg();
      expect(
        resolveTrustedTicket(
          { body: f.getPatchedBody(), head: { ref: BRANCH } },
          { headCommitMessage: msg },
        ),
      ).toEqual({ ok: true, ticket: TICKET });

      // Thread 3: non-force push pins exact proven SHA (<newHead>:refs/heads/<branch>), never symbolic HEAD
      const pushes = f.gitCalls.filter((c) => c[0] === "push");
      expect(pushes).toHaveLength(1);
      expect(pushes[0].join(" ")).not.toMatch(/--force|admin|bypass/i);
      expect(pushes[0]).toContain(`${H2}:refs/heads/${BRANCH}`);
      expect(pushes[0]).not.toContain(`HEAD:refs/heads/${BRANCH}`);

      // Thread 3: privacy scan covers origin/main..<newHead> (not symbolic HEAD)
      const revScan = f.privacyCalls.find((p) => Array.isArray(p?.revs));
      expect(revScan?.revs).toEqual([`origin/main..${H2}`]);

      // Re-ran every contract requirement proof against new head H2
      expect(f.proofCalls).toEqual([
        { req: "REQ-SYNC-1", head: H2 },
        { req: "REQ-SYNC-2", head: H2 },
      ]);

      // Thread 2: refetched GET /pulls/{n} before PATCH and preserved concurrent human summary edit
      const prGets = f.apiCalls.filter(
        (c) => c.method === "GET" && c.path === `/repos/${repo}/pulls/205`,
      );
      expect(prGets.length).toBeGreaterThanOrEqual(2);
      const body = f.getPatchedBody();
      expect(body).toContain(updatedSummary);
      expect(body).toContain(PR_PROSE_VERIFICATION);
      expect(body).toContain(PR_PROSE_RISKS);
      expect(body).toContain(H2);
      expect(f.apiCalls.some((c) => c.path.includes("update-branch"))).toBe(false);
    }

    // Already up to date -> idempotent no-op (zero merge commits, zero pushes, zero proof runs)
    const cur = makeSyncFixture({ upToDate: true });
    const resCur = await cur.invoke();
    expect(resCur.exitCode).toBe(0);
    expect(resCur.data.status).toBe("UP_TO_DATE");
    expect(resCur.data.updated).toBe(false);
    expect(cur.gitCalls.some((c) => c.includes("merge"))).toBe(false);
    expect(cur.gitCalls.some((c) => c[0] === "push")).toBe(false);
    expect(cur.proofCalls).toHaveLength(0);
    expect(cur.getPatchedBody()).toBeNull();
  });
});

describe("REQ-SYNC-2: sdlc pr sync-main enforces bounded retries, cleanup of command-owned commits, post-proof integrity, PR refetch head check, and uncertain-push recovery", () => {
  it("REQ-SYNC-2 retries boundedly, restores command-owned merge commits on non-publication exits, refuses head/dirty drift and stale PR head before PATCH, and recovers after uncertain push failure", async () => {
    // 1. main moves once during proof run -> resets locally and retries cleanly within --max-retries 1
    const retryOk = makeSyncFixture({ mainMovesDuringProofs: 1 });
    const resOk = await retryOk.invoke(["--max-retries", "1"]);
    expect(resOk.exitCode, JSON.stringify(resOk)).toBe(0);
    expect(resOk.data.head).toBe(H3);
    expect(retryOk.gitCalls.filter((c) => c[0] === "push")).toHaveLength(1);
    expect(retryOk.gitCalls.filter((c) => c[0] === "reset")).toHaveLength(1);

    // 2. main keeps moving past retry budget -> fail closed with zero remote push and restores expectedHead
    const retryEx = makeSyncFixture({ mainMovesDuringProofs: 5 });
    const resEx = await retryEx.invoke(["--max-retries", "1"]);
    expect(resEx.exitCode).toBe(1);
    expect(retryEx.gitCalls.filter((c) => c[0] === "push")).toHaveLength(0);
    expect(retryEx.getLocalHead()).toBe(H1);
    expect(resEx.errors.join(" ")).toMatch(/behind|attempt|retry/i);

    // 3. Thread 1: dry-run restores command-owned merge commit so a follow-up normal run succeeds instead of LOCAL_AHEAD
    const dryThenRun = makeSyncFixture({ number: 206 });
    const resDry = await dryThenRun.invoke(["--dry-run"]);
    expect(resDry.exitCode, JSON.stringify(resDry)).toBe(0);
    expect(resDry.data.status).toBe("DRY_RUN");
    expect(dryThenRun.getLocalHead()).toBe(H1);
    expect(dryThenRun.gitCalls.filter((c) => c[0] === "push")).toHaveLength(0);
    const resAfterDry = await dryThenRun.invoke();
    expect(resAfterDry.exitCode, JSON.stringify(resAfterDry)).toBe(0);
    expect(resAfterDry.data.status).toBe("UPDATED");

    // 4. Thread 1: failed proof restores command-owned merge commit (HEAD === currentMergeHead)
    const badProof = makeSyncFixture({ proofFailReq: "REQ-SYNC-2", number: 207 });
    const resProof = await badProof.invoke();
    expect(resProof.exitCode).toBe(1);
    expect(badProof.gitCalls.filter((c) => c[0] === "push")).toHaveLength(0);
    expect(badProof.getPatchedBody()).toBeNull();
    expect(badProof.getLocalHead()).toBe(H1);

    // 5. Thread 3 & Thread 1: if HEAD moves during proofs (unproven commit), refuse to push AND do not reset that non-command commit
    const movedHead = makeSyncFixture({ mutateHeadDuringProofs: H_UNPROVEN, number: 208 });
    const resMoved = await movedHead.invoke();
    expect(resMoved.exitCode).toBe(1);
    expect(movedHead.gitCalls.filter((c) => c[0] === "push")).toHaveLength(0);
    expect(movedHead.getLocalHead()).toBe(H_UNPROVEN);

    // 6. Thread 3: if tracked files become dirty during proofs, refuse to push
    const dirtyProof = makeSyncFixture({ dirtyAfterProofs: true, number: 209 });
    const resDirty = await dirtyProof.invoke();
    expect(resDirty.exitCode).toBe(1);
    expect(dirtyProof.gitCalls.filter((c) => c[0] === "push")).toHaveLength(0);

    // 7. Thread 2: if refetched PR head before PATCH mismatches pushed SHA, refuse to PATCH (RACE)
    const stalePrHead = makeSyncFixture({ postPushRemoteHead: H_UNPROVEN, number: 210 });
    const resStale = await stalePrHead.invoke();
    expect(resStale.exitCode).toBe(1);
    expect(resStale.data?.status).toBe("RACE");
    expect(stalePrHead.getPatchedBody()).toBeNull();

    // 8. Thread 4: push transport error where remote actually accepted H2 and reconcile fetch fails -> retains pending state so retry publishes proofs & PATCH
    const uncertainPush = makeSyncFixture({
      number: 211,
      pushTransportAccepted: true,
      reconcileFetchFails: true,
    });
    const resPushErr = await uncertainPush.invoke();
    expect(resPushErr.exitCode).toBe(1);
    expect(resPushErr.data?.status).toBe("RACE");
    expect(uncertainPush.getPatchedBody()).toBeNull();
    // Retry sees remote head H2 (already up to date with main) and resumes publication from retained pending state
    const resResumed = await uncertainPush.invoke();
    expect(resResumed.exitCode, JSON.stringify(resResumed)).toBe(0);
    expect(resResumed.data?.status).toBe("UPDATED");
    expect(resResumed.data?.head).toBe(H2);
    expect(uncertainPush.getPatchedBody()).toContain(H2);

    // 9. Merge conflict -> runs git merge --abort, zero push, returns CONFLICT
    const conf = makeSyncFixture({ conflict: true, number: 212 });
    const resConf = await conf.invoke();
    expect(resConf.exitCode).toBe(1);
    expect(resConf.data?.status).toBe("CONFLICT");
    expect(conf.gitCalls.some((c) => c.includes("--abort"))).toBe(true);
    expect(conf.gitCalls.filter((c) => c[0] === "push")).toHaveLength(0);

    // 10. Contract hash mismatch vs /run/sdlc/proof-context.json -> fail closed before merge/push
    const badHash = makeSyncFixture({ proofContextHash: "0".repeat(64), number: 213 });
    const resHash = await badHash.invoke();
    expect(resHash.exitCode).toBe(1);
    expect(badHash.gitCalls.filter((c) => c[0] === "push")).toHaveLength(0);
    expect(resHash.errors.join(" ")).toMatch(/contract|hash|mismatch/i);

    // 11. Concurrent remote push rejected (remote still at H1) -> fail closed with RACE, never force-pushes
    const race = makeSyncFixture({ pushRace: true, number: 214 });
    const resRace = await race.invoke();
    expect(resRace.exitCode).toBe(1);
    expect(resRace.data?.status).toBe("RACE");
    expect(JSON.stringify(race.gitCalls)).not.toMatch(/--force/);

    // 12. Fork PR, missing container attestation, missing app token (ignores host GH_TOKEN), bad --max-retries
    expect((await makeSyncFixture({ forkPr: true, number: 215 }).invoke()).exitCode).not.toBe(0);
    expect((await makeSyncFixture({ missingAttest: true, number: 216 }).invoke()).exitCode).not.toBe(0);
    const noTok = makeSyncFixture({ missingToken: true, number: 217 });
    expect((await noTok.invoke()).exitCode).not.toBe(0);
    expect(noTok.gitCalls.filter((c) => c[0] === "push")).toHaveLength(0);
    expect((await makeSyncFixture({ number: 218 }).invoke(["--max-retries", "4"])).exitCode).toBe(2);
    expect((await makeSyncFixture({ number: 219 }).invoke(["--max-retries", "-1"])).exitCode).toBe(2);
  });
});

describe("REQ-SYNC-3: container-merge read-only compare allowlist with zero write endpoints added", () => {
  it("REQ-SYNC-3 permits read-only GET compare for agent-tools and blog, rejects PUT update-branch, and keeps merge-pr free of REST update-branch", async () => {
    expect(isAllowedReadEndpoint(`repos/${TOOLS}/compare/main...${H1}`)).toBe(true);
    expect(isAllowedReadEndpoint(`repos/${BLOG}/compare/main...${H1}`)).toBe(true);
    expect(isAllowedReadEndpoint(`repos/${TOOLS}/pulls/205/update-branch`)).toBe(false);
    expect(isAllowedReadEndpoint(`repos/${TOOLS}/compare/main..${H1}`)).toBe(false);
    expect(isAllowedReadEndpoint(`repos/${TOOLS}/compare/../pulls/1`)).toBe(false);

    const seen = [];
    const transport = createContainerMergeTransport({
      readToken: async () => "tok-compare-1",
      fetchImpl: async (url, init) => {
        seen.push({ url, method: init.method, auth: init.headers?.Authorization });
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ status: "diverged", behind_by: 2 }),
        };
      },
    });
    const r = await transport(["api", `repos/${TOOLS}/compare/main...${H1}`]);
    expect(r.code).toBe(0);
    expect(seen[0]).toEqual({
      url: `https://api.github.com/repos/${TOOLS}/compare/main...${H1}`,
      method: "GET",
      auth: "Bearer tok-compare-1",
    });
    await expect(
      transport(["api", "-X", "PUT", `repos/${TOOLS}/pulls/205/update-branch`]),
    ).rejects.toThrow(/refused/i);

    const mpSrc = readFileSync(join(REPO_ROOT, "bin/merge-pr.mjs"), "utf8");
    const cmSrc = readFileSync(join(REPO_ROOT, "src/lib/container-merge.js"), "utf8");
    expect(mpSrc).not.toContain("/update-branch");
    expect(cmSrc).not.toContain("/update-branch");
  });
});

describe("REQ-SYNC-4: merge-pr fails closed when behind main (no post-grant update-branch, head-bound grants intact)", () => {
  it("REQ-SYNC-4 refuses behind-main or unreadable-compare PRs at merge time for agent-tools and blog, pointing to sdlc pr sync-main, and keeps grants strictly head-bound", async () => {
    // Passkey grant remains strictly bound to exact 40-hex head SHA
    const h1Grant = makeGrant(TOOLS, 205, H1);
    expect(
      verifyGrant({ input: h1Grant, credential: auth.credential, expected: { repo: TOOLS, pr: 205, sha: H1 }, now: NOW }).valid,
    ).toBe(true);
    expect(
      verifyGrant({ input: h1Grant, credential: auth.credential, expected: { repo: TOOLS, pr: 205, sha: H2 }, now: NOW }),
    ).toMatchObject({ valid: false, reason: "sha_mismatch" });

    // 1. mergeStateStatus BEHIND -> fail closed, 0 merges, 0 update-branch calls
    const behindStatus = makeContainerFetch({
      repo: TOOLS,
      number: 205,
      prs: [makePr({ state: "BEHIND", head: H1 })],
      comments: [{ id: 1, body: h1Grant }],
    });
    const err1 = [];
    expect(
      await mergePrMain([TOOLS, "205", "--timeout", "0"], {
        containerMode: true,
        readToken: async () => "tok-app",
        fetchImpl: behindStatus.fetchImpl,
        now: () => NOW,
        sleep: async () => {},
        out: () => {},
        err: (s) => err1.push(s),
      }),
    ).toBe(1);
    expect(behindStatus.getMergeCalls()).toBe(0);
    expect(behindStatus.getUpdateBranchCalls()).toBe(0);
    expect(err1.join("\n")).toMatch(/behind/i);
    expect(err1.join("\n")).toMatch(/sdlc pr sync-main/);

    // 2. mergeStateStatus CLEAN but compare reports behind_by > 0 (blog repo) -> fail closed
    const behindCompare = makeContainerFetch({
      repo: BLOG,
      number: 205,
      prs: [makePr({ repo: BLOG, state: "CLEAN", head: H1 })],
      compares: [{ status: "diverged", behind_by: 1 }],
      comments: [{ id: 1, body: makeGrant(BLOG, 205, H1) }],
    });
    const err2 = [];
    expect(
      await mergePrMain([BLOG, "205", "--timeout", "0"], {
        containerMode: true,
        readToken: async () => "tok-app",
        fetchImpl: behindCompare.fetchImpl,
        now: () => NOW,
        sleep: async () => {},
        out: () => {},
        err: (s) => err2.push(s),
      }),
    ).toBe(1);
    expect(behindCompare.getMergeCalls()).toBe(0);
    expect(err2.join("\n")).toMatch(/behind/i);
    expect(err2.join("\n")).toMatch(/sdlc pr sync-main/);

    // 3. Compare HTTP 500 -> fail closed, 0 merges
    const badCompare = makeContainerFetch({
      repo: TOOLS,
      number: 205,
      prs: [makePr({ state: "CLEAN", head: H1 })],
      compares: [{ httpStatus: 500, body: { message: "boom" } }],
      comments: [{ id: 1, body: h1Grant }],
    });
    expect(
      await mergePrMain([TOOLS, "205", "--timeout", "0"], {
        containerMode: true,
        readToken: async () => "tok-app",
        fetchImpl: badCompare.fetchImpl,
        now: () => NOW,
        sleep: async () => {},
        out: () => {},
        err: () => {},
      }),
    ).toBe(1);
    expect(badCompare.getMergeCalls()).toBe(0);
  });
});

describe("REQ-SYNC-5: grant-request refuses any PR behind main and re-checks on grant receipt", () => {
  it("REQ-SYNC-5 refuses behind-main PRs before readiness/receiver/browser directing coordinator to sdlc pr sync-main, re-checks before saving, and keeps static invariants", async () => {
    for (const [repo, pullObj, compareObj] of [
      [TOOLS, { state: "open", head: { sha: H1 }, base: { ref: "main" }, mergeable_state: "behind" }, { status: "ahead", behind_by: 0 }],
      [BLOG, { state: "open", head: { sha: H1 }, base: { ref: "main" }, mergeable_state: "blocked" }, { status: "diverged", behind_by: 3 }],
      [TOOLS, { state: "open", head: { sha: H1 }, base: { ref: "main" }, mergeable_state: "clean" }, new Error("HTTP 502")],
    ]) {
      let readinessCalled = false;
      let receiverCalled = false;
      let opened = false;
      const err = [];
      const tmpDir = mkdtempSync(join(tmpdir(), "gr-behind-"));
      cleanups.push(tmpDir);
      const code = await grantRequestMain([`${repo}#205`], {
        api: async (path) => {
          if (path === `/repos/${repo}/pulls/205`) return pullObj;
          if (path === `/repos/${repo}/compare/main...${H1}`) {
            if (compareObj instanceof Error) throw compareObj;
            return compareObj;
          }
          throw new Error(`unexpected path: ${path}`);
        },
        now: () => NOW,
        grantsDir: tmpDir,
        readiness: async () => { readinessCalled = true; return new Map(); },
        createReceiver: () => { receiverCalled = true; throw new Error("should not start"); },
        open: async () => { opened = true; },
        stdout: () => {},
        stderr: (s) => err.push(s),
      });
      expect(code).toBe(1);
      expect(readinessCalled).toBe(false);
      expect(receiverCalled).toBe(false);
      expect(opened).toBe(false);
      expect(err.join("\n")).toMatch(/behind|up to date/i);
      expect(err.join("\n")).toMatch(/sdlc pr sync-main/);
    }

    // Main moves while user signs in browser -> receiver re-check rejects saving the grant
    const dir = mkdtempSync(join(tmpdir(), "gr-race-"));
    cleanups.push(dir);
    let compareCount = 0;
    const rcRace = await grantRequestMain([`${TOOLS}#205`, "--exp-hours", "2"], {
      api: async (path) => {
        if (path === `/repos/${TOOLS}/pulls/205`) {
          return { state: "open", head: { sha: H1 }, base: { ref: "main" }, mergeable_state: "clean" };
        }
        if (path === `/repos/${TOOLS}/compare/main...${H1}`) {
          compareCount++;
          return compareCount === 1
            ? { status: "ahead", behind_by: 0 }
            : { status: "diverged", behind_by: 1 };
        }
        if (path.includes("rules/grant-credential.json")) return JSON.stringify(auth.credential);
        throw new Error(`unexpected path: ${path}`);
      },
      now: () => NOW,
      grantsDir: dir,
      readiness: async (_r, prs) => new Map(prs.map((p) => [p, { reasons: [] }])),
      open: async (url) => {
        const u = new URL(url);
        const ret = u.searchParams.get("return");
        const port = Number(new URL(ret).port);
        const resp = await postLoopback(port, `${new URL(ret).pathname}/post`, makeGrant(TOOLS, 205, H1));
        expect(resp.status).toBe(400);
      },
      stdout: () => {},
      stderr: () => {},
    });
    expect(rcRace).toBe(1);
    expect(readdirSync(dir)).toHaveLength(0);

    // Static invariants on bin/grant-request.mjs preserved
    const grSrc = readFileSync(join(REPO_ROOT, "bin/grant-request.mjs"), "utf8");
    expect(grSrc).not.toMatch(/process\.env\.(GH_TOKEN|GITHUB_TOKEN)/);
    expect(grSrc).not.toMatch(/['"`]gh['"`]/);
    expect(grSrc).not.toMatch(/security find-generic-password|keychain/i);
    expect(grSrc).not.toMatch(/Authorization/);
  });
});

describe("REQ-SYNC-6: end-to-end pre-tap sdlc pr sync-main -> grant-request -> immediate merge-pr lifecycle", () => {
  it("REQ-SYNC-6 refuses behind H1, runs contained sync-main H1->H2 with Ticket trailer and proofs, accepts grant on H2, and merges H2 immediately", async () => {
    // 1. grant-request refuses behind H1
    const tmp1 = mkdtempSync(join(tmpdir(), "e2e-1-"));
    cleanups.push(tmp1);
    const err1 = [];
    expect(
      await grantRequestMain([`${TOOLS}#205`], {
        api: async (path) => {
          if (path === `/repos/${TOOLS}/pulls/205`) {
            return { state: "open", head: { sha: H1 }, base: { ref: "main" }, mergeable_state: "behind" };
          }
          return { status: "diverged", behind_by: 1 };
        },
        now: () => NOW,
        grantsDir: tmp1,
        readiness: async () => new Map(),
        open: async () => { throw new Error("must not open"); },
        stdout: () => {},
        stderr: (s) => err1.push(s),
      }),
    ).toBe(1);
    expect(err1.join("\n")).toMatch(/sdlc pr sync-main/);

    // 2. sdlc pr sync-main inside workspace container advances H1 -> H2 with Ticket trailer, proofs, attestation
    const syncFix = makeSyncFixture({ repo: TOOLS, number: 220, head: H1, mergedHeads: [H2] });
    const syncRes = await syncFix.invoke();
    expect(syncRes.exitCode, JSON.stringify(syncRes)).toBe(0);
    expect(syncRes.data.head).toBe(H2);
    expect(syncFix.proofCalls).toHaveLength(2);

    // 3. grant-request accepts up-to-date H2 and saves head-bound grant
    const tmp3 = mkdtempSync(join(tmpdir(), "e2e-3-"));
    cleanups.push(tmp3);
    let savedGrantLine = "";
    const rc3 = await grantRequestMain([`${TOOLS}#220@${H2}`, "--exp-hours", "2"], {
      api: async (path) => {
        if (path === `/repos/${TOOLS}/pulls/220`) {
          return { state: "open", head: { sha: H2 }, base: { ref: "main" }, mergeable_state: "blocked" };
        }
        if (path === `/repos/${TOOLS}/compare/main...${H2}`) {
          return { status: "ahead", behind_by: 0 };
        }
        if (path.includes("rules/grant-credential.json")) return JSON.stringify(auth.credential);
        throw new Error(`unexpected path: ${path}`);
      },
      now: () => NOW,
      grantsDir: tmp3,
      readiness: async (_r, prs) => new Map(prs.map((p) => [p, { reasons: ["check pending: sdlc / grant-valid"] }])),
      open: async (url) => {
        const u = new URL(url);
        const ret = u.searchParams.get("return");
        const port = Number(new URL(ret).port);
        savedGrantLine = makeGrant(TOOLS, 220, H2);
        const resp = await postLoopback(port, `${new URL(ret).pathname}/post`, savedGrantLine);
        expect(resp.status).toBe(200);
      },
      stdout: () => {},
      stderr: () => {},
    });
    expect(rc3).toBe(0);
    expect(savedGrantLine).toMatch(/^sdlc-grant-v2 /);

    // 4. merge-pr merges up-to-date H2 immediately via pinned GraphQL mergePullRequest
    const mergeFake = makeContainerFetch({
      repo: TOOLS,
      number: 220,
      prs: [
        makePr({ number: 220, state: "CLEAN", prState: "OPEN", head: H2 }),
        makePr({ number: 220, state: "CLEAN", prState: "MERGED", head: H2 }),
      ],
      compares: [{ status: "ahead", behind_by: 0 }],
      comments: [{ id: 10, body: savedGrantLine }],
    });
    const out4 = [];
    const err4 = [];
    const rc4 = await mergePrMain([TOOLS, "220", "--timeout", "0"], {
      containerMode: true,
      readToken: async () => "tok-app",
      fetchImpl: mergeFake.fetchImpl,
      now: () => NOW,
      sleep: async () => {},
      out: (s) => out4.push(s),
      err: (s) => err4.push(s),
    });
    expect(rc4, err4.join("\n")).toBe(0);
    expect(mergeFake.getMergeCalls()).toBe(1);
    expect(mergeFake.getUpdateBranchCalls()).toBe(0);
    expect(out4.join("\n")).toContain(`merged ${TOOLS}#220 @ ${H2.slice(0, 7)}`);
    expect(out4.join("\n")).toMatch(/rule-suite:\s*pass/i);
  });
});
