// @ts-check
// Failing-first tests for JAM-359: deterministic opt-in enrolment for
// the contract gate, the grant-page admin patch, and grant-valid independence.
import { describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { APP_LOGIN } from "../src/lib/attest.js";
import * as binding from "../src/lib/contract-binding.js";
import { runContractGate } from "../src/lib/contract-gate.js";
import {
  checkPullRequest,
  evaluatePasskeyGrant,
} from "../bin/grant-valid.mjs";
import { makeAuthenticator } from "./fixtures/soft-authenticator.js";
import { encodeGrant } from "../src/lib/grant.js";
import { makeDocument, GRANT_IDS } from "./fixtures/fake-dom.js";

const REPO = "JamesMillerBlog/agent-tools";
const FORK_REPO = "attacker/agent-tools";
const HEAD = "a".repeat(40);
const BASE = "b".repeat(40);
const TICKET = "JAM-359";

const ENROLMENT_VECTORS = [
  {
    name: "human PR on normal branch",
    pr: {
      title: "chore: tidy docs",
      body: "Just a small cleanup.",
      user: { login: "JamesMillerBlog", type: "User" },
      head: { ref: "chore/tidy", sha: HEAD, repo: { full_name: REPO } },
      base: { ref: "main", repo: { full_name: REPO, default_branch: "main" } },
    },
    expected: { enrolled: false, reason: "not-enrolled", isFork: false },
  },
  {
    name: "dependabot PR on dependabot/ branch",
    pr: {
      title: "chore(deps): bump vitest",
      body: "Bumps vitest.",
      user: { login: "dependabot[bot]", type: "Bot" },
      head: {
        ref: "dependabot/npm_and_yarn/vitest-5.1.3",
        sha: HEAD,
        repo: { full_name: REPO },
      },
      base: { ref: "main", repo: { full_name: REPO, default_branch: "main" } },
    },
    expected: { enrolled: false, reason: "not-enrolled", isFork: false },
  },
  {
    name: "app-authored PR (REST Bot) on non-sdlc/ branch",
    pr: {
      title: "feat: sneak out",
      body: "No sdlc prefix here.",
      user: { login: APP_LOGIN, type: "Bot" },
      head: { ref: "feature/no-prefix", sha: HEAD, repo: { full_name: REPO } },
      base: { ref: "main", repo: { full_name: REPO, default_branch: "main" } },
    },
    expected: { enrolled: true, reason: "app-author", isFork: false },
  },
  {
    name: "app-authored PR (GraphQL Bot without [bot] suffix) on non-sdlc/ branch",
    pr: {
      title: "feat: graphql",
      body: "",
      user: { login: "agent-sdlc-tools", __typename: "Bot" },
      head: { ref: "feature/gql", sha: HEAD, repo: { full_name: REPO } },
      base: { ref: "main", repo: { full_name: REPO, default_branch: "main" } },
    },
    expected: { enrolled: true, reason: "app-author", isFork: false },
  },
  {
    name: "app-authored PR (exact APP_LOGIN without type discriminator)",
    pr: {
      title: "feat: untyped",
      body: "",
      user: { login: APP_LOGIN },
      head: { ref: "fix/untyped", sha: HEAD, repo: { full_name: REPO } },
      base: { ref: "main", repo: { full_name: REPO, default_branch: "main" } },
    },
    expected: { enrolled: true, reason: "app-author", isFork: false },
  },
  {
    name: "same-repo human PR on sdlc/ branch",
    pr: {
      title: "feat: opted in",
      body: `Ticket: [${TICKET}]`,
      user: { login: "JamesMillerBlog", type: "User" },
      head: { ref: `sdlc/${TICKET}/opt-in`, sha: HEAD, repo: { full_name: REPO } },
      base: { ref: "main", repo: { full_name: REPO, default_branch: "main" } },
    },
    expected: { enrolled: true, reason: "sdlc-branch", isFork: false },
  },
  {
    name: "fork PR with sdlc/ head branch (enrolled-and-failing)",
    pr: {
      title: "feat: fork spoof",
      body: `Ticket: [${TICKET}]`,
      user: { login: "outside-contributor", type: "User" },
      head: {
        ref: `sdlc/${TICKET}/fork-attempt`,
        sha: HEAD,
        repo: { full_name: FORK_REPO },
      },
      base: { ref: "main", repo: { full_name: REPO, default_branch: "main" } },
    },
    expected: { enrolled: true, reason: "fork-sdlc-branch", isFork: true },
  },
  {
    name: "deleted-fork PR (head.repo === null) with sdlc/ head branch",
    pr: {
      title: "feat: deleted fork",
      body: "",
      user: { login: "outside-contributor", type: "User" },
      head: {
        ref: `sdlc/${TICKET}/deleted-fork`,
        sha: HEAD,
        repo: null,
      },
      base: { ref: "main", repo: { full_name: REPO, default_branch: "main" } },
    },
    expected: { enrolled: true, reason: "fork-sdlc-branch", isFork: true },
  },
  {
    name: "title and body spoof claiming app author has no effect",
    pr: {
      title: `PR by ${APP_LOGIN} on sdlc/${TICKET}/fake`,
      body: `Author: ${APP_LOGIN}\nuser.login=${APP_LOGIN}\nuser.type=Bot\nhead.ref=sdlc/${TICKET}/fake`,
      user: { login: "JamesMillerBlog", type: "User" },
      head: { ref: "docs/update", sha: HEAD, repo: { full_name: REPO } },
      base: { ref: "main", repo: { full_name: REPO, default_branch: "main" } },
    },
    expected: { enrolled: false, reason: "not-enrolled", isFork: false },
  },
  {
    name: "User account mimicking app login with type User is not app author",
    pr: {
      title: "spoof",
      body: "",
      user: { login: APP_LOGIN, type: "User" },
      head: { ref: "docs/spoof", sha: HEAD, repo: { full_name: REPO } },
      base: { ref: "main", repo: { full_name: REPO, default_branch: "main" } },
    },
    expected: { enrolled: false, reason: "not-enrolled", isFork: false },
  },
  {
    name: "same-repo PR with different case in full_name is not a fork",
    pr: {
      title: "case check",
      body: "",
      user: { login: "JamesMillerBlog", type: "User" },
      head: {
        ref: `sdlc/${TICKET}/case`,
        sha: HEAD,
        repo: { full_name: "jamesmillerblog/agent-tools" },
      },
      base: { ref: "main", repo: { full_name: REPO, default_branch: "main" } },
    },
    expected: { enrolled: true, reason: "sdlc-branch", isFork: false },
  },
];

async function withGateEvent(pr, fn) {
  const dir = await mkdtemp(join(tmpdir(), "enrol-gate-"));
  const eventPath = join(dir, "event.json");
  try {
    await writeFile(
      eventPath,
      JSON.stringify({
        repository: { default_branch: "main" },
        pull_request: pr,
      }),
    );
    return await fn(eventPath);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function makeFakeApi(livePr, { commitMsg = "chore: update\n", files = [] } = {}) {
  return vi.fn(async (path) => {
    if (path === `/repos/${REPO}/pulls/${livePr.number}`) return livePr;
    if (path.startsWith(`/repos/${REPO}/pulls/${livePr.number}/files`)) return files;
    if (path === `/repos/${REPO}/commits/${HEAD}`) {
      return { sha: HEAD, commit: { message: commitMsg } };
    }
    throw new Error(`unexpected API call: ${path}`);
  });
}

function applyGrantPagePatchToScratch() {
  const scratch = mkdtempSync(join(tmpdir(), "enrol-gp-"));
  const resolveRef = (candidate) => {
    const r = spawnSync("git", ["rev-parse", "--verify", "--quiet", candidate], {
      encoding: "utf8",
    });
    return r.status === 0 ? r.stdout.trim() : null;
  };
  const baseSha = resolveRef("origin/main") ?? resolveRef("main") ?? resolveRef("HEAD");
  const clone = spawnSync("git", ["clone", "--no-hardlinks", ".", scratch], {
    stdio: "pipe",
  });
  expect(clone.status, clone.stderr.toString()).toBe(0);
  const co = spawnSync("git", ["-C", scratch, "checkout", /** @type {string} */ (baseSha)], {
    stdio: "pipe",
  });
  expect(co.status, co.stderr.toString()).toBe(0);
  const patchPath = new URL(
    "../patches/proofs-activation-v3/grant-page-contract-check.patch",
    import.meta.url,
  ).pathname;
  const apply = spawnSync("git", ["-C", scratch, "apply", patchPath], {
    stdio: "pipe",
  });
  expect(apply.status, apply.stderr.toString()).toBe(0);
  return scratch;
}

describe("contract gate & grant page opt-in enrolment (JAM-359)", () => {
  it("classifyEnrollment matches every enrolment vector deterministically", () => {
    expect(typeof binding.classifyEnrollment).toBe("function");
    expect(binding.NOT_ENROLLED_SUMMARY).toBe("not enrolled");
    for (const v of ENROLMENT_VECTORS) {
      expect(binding.classifyEnrollment(v.pr), v.name).toEqual(v.expected);
    }
  });

  it("gate: non-enrolled human and dependabot PRs pass with summary 'not enrolled'", async () => {
    for (const v of ENROLMENT_VECTORS.slice(0, 2)) {
      const livePr = { number: 113, ...v.pr };
      const api = makeFakeApi(livePr);
      const res = await withGateEvent(livePr, (eventPath) =>
        runContractGate(
          {
            env: {
              GITHUB_EVENT_PATH: eventPath,
              GITHUB_REPOSITORY: REPO,
              GITHUB_SHA: BASE,
              GH_TOKEN: "tok",
            },
          },
          { api },
        ),
      );
      expect(res.ok, v.name).toBe(true);
      expect(res.exitCode, v.name).toBe(0);
      expect(res.enrolled, v.name).toBe(false);
      expect(res.summary, v.name).toBe("not enrolled");
      expect(res.checks, v.name).toEqual([
        { name: "contract", status: "skip", message: "not enrolled" },
      ]);
      // Must not fetch PR files or head commit for non-enrolled PRs
      expect(api).toHaveBeenCalledTimes(1);
    }
  });

  it("gate: app-authored PR on non-sdlc/ branch is enrolled and FAILS", async () => {
    const livePr = { number: 114, ...ENROLMENT_VECTORS[2].pr };
    const api = makeFakeApi(livePr, {
      commitMsg: `feat: sneak\n\nTicket: ${TICKET}\n`,
    });
    const res = await withGateEvent(livePr, (eventPath) =>
      runContractGate(
        {
          env: {
            GITHUB_EVENT_PATH: eventPath,
            GITHUB_REPOSITORY: REPO,
            GITHUB_SHA: BASE,
            GH_TOKEN: "tok",
          },
        },
        { api },
      ),
    );
    expect(res.ok).toBe(false);
    expect(res.exitCode).toBe(1);
    expect(res.checks[0].status).toBe("fail");
  });

  it("gate: human PR on sdlc/ branch without contract fails closed", async () => {
    const livePr = {
      number: 115,
      ...ENROLMENT_VECTORS[5].pr,
      body: "No ticket line here.",
    };
    const api = makeFakeApi(livePr, { commitMsg: "feat: no trailer\n" });
    const res = await withGateEvent(livePr, (eventPath) =>
      runContractGate(
        {
          env: {
            GITHUB_EVENT_PATH: eventPath,
            GITHUB_REPOSITORY: REPO,
            GITHUB_SHA: BASE,
            GH_TOKEN: "tok",
          },
        },
        { api },
      ),
    );
    expect(res.ok).toBe(false);
    expect(res.exitCode).toBe(1);
  });

  it("gate: fork PR and deleted-fork PR with sdlc/ head branch fail closed (never a free pass)", async () => {
    for (const v of [ENROLMENT_VECTORS[6], ENROLMENT_VECTORS[7]]) {
      const livePr = { number: 116, ...v.pr };
      const api = makeFakeApi(livePr);
      const res = await withGateEvent(livePr, (eventPath) =>
        runContractGate(
          {
            env: {
              GITHUB_EVENT_PATH: eventPath,
              GITHUB_REPOSITORY: REPO,
              GITHUB_SHA: BASE,
              GH_TOKEN: "tok",
            },
          },
          { api },
        ),
      );
      expect(res.ok, v.name).toBe(false);
      expect(res.exitCode, v.name).toBe(1);
      expect(res.enrolled, v.name).toBe(true);
      expect(res.checks[0].message, v.name).toMatch(/fork/i);
    }
  });

  it("gate: title/body spoof attempts claiming app author do not enroll a human PR", async () => {
    const livePr = { number: 117, ...ENROLMENT_VECTORS[8].pr };
    const api = makeFakeApi(livePr);
    const res = await withGateEvent(livePr, (eventPath) =>
      runContractGate(
        {
          env: {
            GITHUB_EVENT_PATH: eventPath,
            GITHUB_REPOSITORY: REPO,
            GITHUB_SHA: BASE,
            GH_TOKEN: "tok",
          },
        },
        { api },
      ),
    );
    expect(res.ok).toBe(true);
    expect(res.exitCode).toBe(0);
    expect(res.enrolled).toBe(false);
    expect(res.summary).toBe("not enrolled");
  });

  it("run-contract-gate.mjs.txt writes 'not enrolled' to GITHUB_STEP_SUMMARY and exits 0", () => {
    const dir = mkdtempSync(join(tmpdir(), "enrol-runner-"));
    try {
      const eventPath = join(dir, "event.json");
      const summaryPath = join(dir, "summary.md");
      const preloadPath = join(dir, "preload.mjs");
      const runnerCopyPath = join(dir, "run-contract-gate.mjs");
      const gateUrl = new URL("../src/lib/contract-gate.js", import.meta.url).href;
      const runnerSrc = readFileSync(
        new URL(
          "../patches/proofs-activation-v3/run-contract-gate.mjs.txt",
          import.meta.url,
        ),
        "utf8",
      ).replace("../../src/lib/contract-gate.js", gateUrl);
      writeFileSync(runnerCopyPath, runnerSrc);
      const livePr = { number: 118, ...ENROLMENT_VECTORS[0].pr };
      writeFileSync(
        eventPath,
        JSON.stringify({
          repository: { default_branch: "main" },
          pull_request: livePr,
        }),
      );
      writeFileSync(
        preloadPath,
        `globalThis.fetch = async (url) => new Response(JSON.stringify(${JSON.stringify(livePr)}), { status: 200, headers: { 'Content-Type': 'application/json' } });\n`,
      );
      const run = spawnSync(
        process.execPath,
        ["--import", pathToFileURL(preloadPath).href, runnerCopyPath],
        {
          env: {
            ...process.env,
            GITHUB_EVENT_PATH: eventPath,
            GITHUB_STEP_SUMMARY: summaryPath,
            GITHUB_REPOSITORY: REPO,
            GITHUB_SHA: BASE,
            GH_TOKEN: "tok",
          },
          encoding: "utf8",
        },
      );
      expect(run.status, run.stderr).toBe(0);
      expect(run.stdout).toContain("not enrolled");
      expect(readFileSync(summaryPath, "utf8")).toContain("not enrolled");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("grant page patch: parity with contract-binding, visible 'not enrolled' label, disagreement refused, and sign() re-check", async () => {
    const scratch = applyGrantPagePatchToScratch();
    try {
      const grantMod = await import(
        pathToFileURL(join(scratch, "grant-page-src/grant.js")).href
      );
      // Parity test across every enrolment vector
      expect(typeof grantMod.classifyEnrollment).toBe("function");
      expect(grantMod.NOT_ENROLLED_SUMMARY).toBe(binding.NOT_ENROLLED_SUMMARY);
      for (const v of ENROLMENT_VECTORS) {
        expect(grantMod.classifyEnrollment(v.pr), v.name).toEqual(
          binding.classifyEnrollment(v.pr),
        );
      }

      const jsonRes = (body) => ({ ok: true, json: async () => body });
      const baseCheckRun = (overrides = {}) => ({
        id: 10,
        name: "contract-gate",
        app: { slug: "github-actions" },
        head_sha: HEAD,
        status: "completed",
        conclusion: "success",
        started_at: "2026-12-22T08:00:00Z",
        completed_at: "2026-12-22T08:01:00Z",
        details_url: `https://github.com/${REPO}/actions/runs/55555/job/777`,
        output: { title: "SDLC contract gate", summary: "not enrolled" },
        ...overrides,
      });
      const baseWfRun = (overrides = {}) => ({
        id: 55555,
        event: "pull_request_target",
        path: ".github/workflows/contract-gate.yml",
        status: "completed",
        conclusion: "success",
        head_branch: "main",
        head_sha: HEAD,
        repository: { full_name: REPO },
        pull_requests: [{ number: 120, head: { sha: HEAD } }],
        ...overrides,
      });

      const runPage = async ({
        pull,
        commitMsg = "chore: update\n",
        checkRuns = { total_count: 1, check_runs: [baseCheckRun()] },
        wfRun = baseWfRun(),
      }) => {
        const doc = makeDocument(GRANT_IDS);
        const credsGet = vi.fn(async () => {
          throw new Error("CANCELLED");
        });
        const app = grantMod.createApp({
          document: doc,
          config: {
            origin: "https://grants.example",
            rpId: "grants.example",
            allowedRepos: [REPO],
            apiBase: "https://api.github.com",
          },
          location: {
            origin: "https://grants.example",
            search: `?pr=${encodeURIComponent(REPO)}%23120`,
          },
          credentials: { get: credsGet },
          fetch: async (url) => {
            const u = String(url);
            if (u.includes("/pulls/120")) return jsonRes(pull);
            if (u.includes(`/commits/${HEAD}/check-runs`)) return jsonRes(checkRuns);
            if (u.includes(`/commits/${HEAD}`))
              return jsonRes({ sha: HEAD, commit: { message: commitMsg } });
            if (u.includes("/actions/runs/")) return jsonRes(wfRun);
            throw new Error(`unexpected ${u}`);
          },
        });
        await app.start();
        return { app, doc, credsGet };
      };

      // 1. Non-enrolled human PR with trusted 'not enrolled' gate run: grantable + visible label
      const human = { state: "open", draft: false, ...ENROLMENT_VECTORS[0].pr };
      const okHuman = await runPage({ pull: human });
      expect(okHuman.doc.byId.sign.hidden).toBe(false);
      expect(okHuman.doc.byId.list.children[0].textContent).toContain("not enrolled");
      await okHuman.app.sign();
      expect(okHuman.credsGet).toHaveBeenCalledTimes(1);

      // 2. Non-enrolled PR with empty Actions job summary (no output.summary text): still grantable if trusted check passed
      const emptySummary = await runPage({
        pull: human,
        checkRuns: {
          total_count: 1,
          check_runs: [baseCheckRun({ output: { title: null, summary: null } })],
        },
      });
      expect(emptySummary.doc.byId.sign.hidden).toBe(false);
      expect(emptySummary.doc.byId.list.children[0].textContent).toContain("not enrolled");

      // 3. Non-enrolled PR with MISSING contract-gate check run: REFUSED
      const missingCheck = await runPage({
        pull: human,
        checkRuns: { total_count: 0, check_runs: [] },
      });
      expect(missingCheck.doc.byId.sign.hidden).toBe(true);

      // 4. Non-enrolled PR where trusted gate summary disagrees (claims enrolled contract): REFUSED
      const disagreeNonEnrolled = await runPage({
        pull: human,
        checkRuns: {
          total_count: 1,
          check_runs: [
            baseCheckRun({
              output: { title: "SDLC contract gate", summary: "contract abc123, approved" },
            }),
          ],
        },
      });
      expect(disagreeNonEnrolled.doc.byId.sign.hidden).toBe(true);

      // 5. Enrolled PR where trusted gate summary claims 'not enrolled': REFUSED
      const enrolledPr = {
        state: "open",
        draft: false,
        ...ENROLMENT_VECTORS[5].pr,
        body: `Ticket: [${TICKET}](https://linear.app/issue/${TICKET})`,
      };
      const disagreeEnrolled = await runPage({
        pull: enrolledPr,
        commitMsg: `feat\n\nTicket: ${TICKET}\n`,
        checkRuns: {
          total_count: 1,
          check_runs: [baseCheckRun({ output: { summary: "not enrolled" } })],
        },
      });
      expect(disagreeEnrolled.doc.byId.sign.hidden).toBe(true);

      // 6. Fork PR with sdlc/ branch: REFUSED on grant page
      const forkPr = {
        state: "open",
        draft: false,
        ...ENROLMENT_VECTORS[6].pr,
        body: `Ticket: [${TICKET}](https://linear.app/issue/${TICKET})`,
      };
      const forkRes = await runPage({
        pull: forkPr,
        commitMsg: `feat\n\nTicket: ${TICKET}\n`,
      });
      expect(forkRes.doc.byId.sign.hidden).toBe(true);

      // 7. App-authored PR on non-sdlc/ branch: REFUSED on grant page
      const appNonSdlc = { state: "open", draft: false, ...ENROLMENT_VECTORS[2].pr };
      const appRes = await runPage({
        pull: appNonSdlc,
        commitMsg: `feat\n\nTicket: ${TICKET}\n`,
      });
      expect(appRes.doc.byId.sign.hidden).toBe(true);

      // 8. Re-check before sign: head branch changes to sdlc/ before sign -> aborts BEFORE credentials.get
      const mutable = { ...human, head: { ...human.head } };
      const racePage = await runPage({ pull: mutable });
      expect(racePage.doc.byId.sign.hidden).toBe(false);
      mutable.head.ref = `sdlc/${TICKET}/turned-enrolled`;
      await racePage.app.sign();
      expect(racePage.credsGet).not.toHaveBeenCalled();
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  }, 20_000);

  it("grant-valid: does not depend on contract-gate for non-enrolled PRs and stays strict for enrolled PRs", async () => {
    const auth = makeAuthenticator();
    const now = Date.parse("2026-12-22T09:00:00.000Z");
    const exp = new Date(now + 3_600_000).toISOString();
    const makeGrantComment = (prNumber) => ({
      id: 1,
      body: encodeGrant(
        auth.assert({ entries: [{ repo: REPO, pr: prNumber, sha: HEAD }], exp }),
      ),
    });

    // Non-enrolled human PR with valid head-bound v2 grant -> valid, no contract-gate call
    const humanPr = {
      number: 121,
      state: "open",
      ...ENROLMENT_VECTORS[0].pr,
    };
    const humanEval = evaluatePasskeyGrant(
      humanPr,
      [makeGrantComment(121)],
      auth.credential,
      REPO,
      now,
    );
    expect(humanEval.valid).toBe(true);

    const apiPaths = /** @type {string[]} */ ([]);
    const humanRes = await checkPullRequest(
      async (path, method) => {
        apiPaths.push(`${method ?? "GET"} ${path}`);
        if (method) return { id: 99 };
        if (path.includes("/check-runs?")) return { check_runs: [] };
        if (path.includes("/issues/121/comments")) return [makeGrantComment(121)];
        if (path.includes("/pulls?state=open")) return [humanPr];
        return humanPr;
      },
      REPO,
      121,
      { mode: "passkey", now: () => now, credentialLoader: async () => ({ credential: auth.credential }) },
    );
    expect(humanRes.valid).toBe(true);
    expect(apiPaths.some((p) => p.includes("contract-gate"))).toBe(false);

    // Enrolled PR without a v2 grant -> STILL refused by grant-valid
    const enrolledPr = {
      number: 122,
      state: "open",
      ...ENROLMENT_VECTORS[5].pr,
    };
    const enrolledEval = evaluatePasskeyGrant(
      enrolledPr,
      [],
      auth.credential,
      REPO,
      now,
    );
    expect(enrolledEval.valid).toBe(false);
  });
});
