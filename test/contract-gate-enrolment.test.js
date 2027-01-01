// @ts-check
// Tests for JAM-359 opt-in enrolment + PR #113 security review fixes:
// MUST-1 (distinct job/check names contract-gate-enrolled / contract-gate-not-enrolled; no output.summary),
// MUST-2 (fail-closed isFork on undefined/{} head.repo or missing base.repo.full_name),
// Freshness (run created_at vs commit committer date and timeline branch/head events),
// NICE-1 (case-insensitive isAppAuthor / normalizeBotLogin),
// NICE-2 (SDLC_APP_LOGIN parity + expanded attack/edge vectors),
// NICE-5 (no raw untrusted branch name interpolated into fork error message).
import { describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { APP_LOGIN } from "../src/lib/attest.js";
import { normalizeBotLogin, isAppAuthor } from "../src/lib/pr-threads.js";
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
    name: "dependabot PR on sdlc/ branch is enrolled",
    pr: {
      title: "chore(deps): dep on sdlc branch",
      body: "",
      user: { login: "dependabot[bot]", type: "Bot" },
      head: {
        ref: `sdlc/${TICKET}/dep`,
        sha: HEAD,
        repo: { full_name: REPO },
      },
      base: { ref: "main", repo: { full_name: REPO, default_branch: "main" } },
    },
    expected: { enrolled: true, reason: "sdlc-branch", isFork: false },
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
    name: "app-authored PR (mixed-case Agent-SDLC-Tools[bot])",
    pr: {
      title: "feat: mixed case",
      body: "",
      user: { login: "Agent-SDLC-Tools[bot]", type: "Bot" },
      head: { ref: "feature/mixed", sha: HEAD, repo: { full_name: REPO } },
      base: { ref: "main", repo: { full_name: REPO, default_branch: "main" } },
    },
    expected: { enrolled: true, reason: "app-author", isFork: false },
  },
  {
    name: "app-authored PR (uppercase [BOT] suffix)",
    pr: {
      title: "feat: upper bot suffix",
      body: "",
      user: { login: "agent-sdlc-tools[BOT]", type: "Bot" },
      head: { ref: "feature/upper", sha: HEAD, repo: { full_name: REPO } },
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
    name: "app-authored fork PR (isApp: true, isFork: true)",
    pr: {
      title: "feat: app fork",
      body: "",
      user: { login: APP_LOGIN, type: "Bot" },
      head: { ref: "feature/app-fork", sha: HEAD, repo: { full_name: FORK_REPO } },
      base: { ref: "main", repo: { full_name: REPO, default_branch: "main" } },
    },
    expected: { enrolled: true, reason: "app-author", isFork: true },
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
    name: "MUST-2: missing head.repo (undefined) with sdlc/ head branch fails closed as fork",
    pr: {
      title: "feat: undefined head.repo",
      body: "",
      user: { login: "JamesMillerBlog", type: "User" },
      head: { ref: `sdlc/${TICKET}/undef-repo`, sha: HEAD },
      base: { ref: "main", repo: { full_name: REPO, default_branch: "main" } },
    },
    expected: { enrolled: true, reason: "fork-sdlc-branch", isFork: true },
  },
  {
    name: "MUST-2: empty head.repo ({}) with sdlc/ head branch fails closed as fork",
    pr: {
      title: "feat: empty head.repo",
      body: "",
      user: { login: "JamesMillerBlog", type: "User" },
      head: { ref: `sdlc/${TICKET}/empty-repo`, sha: HEAD, repo: {} },
      base: { ref: "main", repo: { full_name: REPO, default_branch: "main" } },
    },
    expected: { enrolled: true, reason: "fork-sdlc-branch", isFork: true },
  },
  {
    name: "MUST-2: missing base.repo.full_name with sdlc/ head branch fails closed as fork",
    pr: {
      title: "feat: missing base repo name",
      body: "",
      user: { login: "JamesMillerBlog", type: "User" },
      head: { ref: `sdlc/${TICKET}/no-base-repo`, sha: HEAD, repo: { full_name: REPO } },
      base: { ref: "main", repo: { default_branch: "main" } },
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
    name: "GraphQL __typename User mimicking app login is not app author",
    pr: {
      title: "spoof gql",
      body: "",
      user: { login: "agent-sdlc-tools", __typename: "User" },
      head: { ref: "docs/spoof-gql", sha: HEAD, repo: { full_name: REPO } },
      base: { ref: "main", repo: { full_name: REPO, default_branch: "main" } },
    },
    expected: { enrolled: false, reason: "not-enrolled", isFork: false },
  },
  ...["SDLC/JAM-359/x", "sdlc-/JAM-359/x", "./sdlc/JAM-359/x", "refs/heads/sdlc/JAM-359/x"].map(
    (ref) => ({
      name: `branch lookalike ${ref} is not enrolled`,
      pr: {
        title: "lookalike",
        body: "",
        user: { login: "JamesMillerBlog", type: "User" },
        head: { ref, sha: HEAD, repo: { full_name: REPO } },
        base: { ref: "main", repo: { full_name: REPO, default_branch: "main" } },
      },
      expected: { enrolled: false, reason: "not-enrolled", isFork: false },
    }),
  ),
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
  return { scratch, patchPath };
}

describe("contract gate & grant page opt-in enrolment (JAM-359)", () => {
  it("NICE-1: normalizeBotLogin and isAppAuthor are case-insensitive while keeping Bot checks", () => {
    expect(normalizeBotLogin("Agent-SDLC-Tools[BOT]")).toBe("agent-sdlc-tools");
    expect(isAppAuthor({ login: "Agent-SDLC-Tools[bot]", type: "Bot" })).toBe(true);
    expect(isAppAuthor({ login: "AGENT-SDLC-TOOLS", __typename: "Bot" })).toBe(true);
    expect(isAppAuthor({ login: "Agent-SDLC-Tools[bot]", type: "User" })).toBe(false);
    expect(isAppAuthor({ login: "agent-sdlc-tools", __typename: "User" })).toBe(false);
  });

  it("classifyEnrollment matches every enrolment vector deterministically", () => {
    expect(binding.CONTRACT_GATE_ENROLLED_CHECK).toBe("contract-gate-enrolled");
    expect(binding.CONTRACT_GATE_NOT_ENROLLED_CHECK).toBe("contract-gate-not-enrolled");
    expect(binding.NOT_ENROLLED_SUMMARY).toBe("not enrolled");
    for (const v of ENROLMENT_VECTORS) {
      expect(binding.classifyEnrollment(v.pr), v.name).toEqual(v.expected);
    }
  });

  it("MUST-1: contract-gate.yml.txt uses distinct read-only jobs, EXPECTED_ENROLLED, concurrency, and edit/sync/reopen triggers", () => {
    const wf = readFileSync(
      new URL(
        "../patches/proofs-activation-v3/contract-gate.yml.txt",
        import.meta.url,
      ),
      "utf8",
    );
    expect(wf).toContain("contract-gate-enrolled:");
    expect(wf).toContain("contract-gate-not-enrolled:");
    expect(wf).toContain("classifyEnrollment");
    expect(wf).toContain("types: [opened, synchronize, reopened, edited]");
    expect(wf).toContain("EXPECTED_ENROLLED: 'true'");
    expect(wf).toContain("EXPECTED_ENROLLED: 'false'");
    expect(wf).toContain("concurrency:");
    expect(wf).toContain("cancel-in-progress: ${{ github.event.action == 'synchronize' && github.run_attempt == 1 }}");
    expect(wf).toContain("needs: classify");
    expect(wf).not.toMatch(/checks:\s*write/);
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
      expect(api).toHaveBeenCalledTimes(1);
    }
  });

  it("gate: app-authored PR on non-sdlc/ branch is enrolled and FAILS", async () => {
    const livePr = {
      number: 114,
      ...ENROLMENT_VECTORS.find((v) => v.name.includes("REST Bot")).pr,
    };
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
  });

  it("gate: app-authored fork PR and fork/missing-repo sdlc/ PRs fail closed with sanitized message (MUST-2, NICE-5)", async () => {
    const forkVectors = ENROLMENT_VECTORS.filter((v) => v.expected.isFork);
    expect(forkVectors.length).toBeGreaterThanOrEqual(5);
    for (const v of forkVectors) {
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
      // NICE-5: never interpolate untrusted head.ref directly into markdown message
      expect(res.checks[0].message, v.name).not.toContain(livePr.head.ref);
    }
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
        `globalThis.fetch = async () => new Response(JSON.stringify(${JSON.stringify(livePr)}), { status: 200, headers: { 'Content-Type': 'application/json' } });\n`,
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

      // R2 MUST-2: EXPECTED_ENROLLED='true' when live PR is not enrolled MUST exit 1
      const mismatch = spawnSync(
        process.execPath,
        ["--import", pathToFileURL(preloadPath).href, runnerCopyPath],
        {
          env: {
            ...process.env,
            EXPECTED_ENROLLED: "true",
            GITHUB_EVENT_PATH: eventPath,
            GITHUB_STEP_SUMMARY: summaryPath,
            GITHUB_REPOSITORY: REPO,
            GITHUB_SHA: BASE,
            GH_TOKEN: "tok",
          },
          encoding: "utf8",
        },
      );
      expect(mismatch.status).toBe(1);
      expect(mismatch.stdout).toContain("enrolment mismatch");

      // R2 MUST-2: EXPECTED_ENROLLED='false' when live PR IS enrolled (fork sdlc/) MUST exit 1
      const enrolledLivePr = { number: 119, ...ENROLMENT_VECTORS.find((v) => v.name.includes("fork PR with sdlc/")).pr };
      const enrolledEventPath = join(dir, "event-enrolled.json");
      const enrolledPreloadPath = join(dir, "preload-enrolled.mjs");
      writeFileSync(
        enrolledEventPath,
        JSON.stringify({
          repository: { default_branch: "main" },
          pull_request: enrolledLivePr,
        }),
      );
      writeFileSync(
        enrolledPreloadPath,
        `globalThis.fetch = async () => new Response(JSON.stringify(${JSON.stringify(enrolledLivePr)}), { status: 200, headers: { 'Content-Type': 'application/json' } });\n`,
      );
      const mismatch2 = spawnSync(
        process.execPath,
        ["--import", pathToFileURL(enrolledPreloadPath).href, runnerCopyPath],
        {
          env: {
            ...process.env,
            EXPECTED_ENROLLED: "false",
            GITHUB_EVENT_PATH: enrolledEventPath,
            GITHUB_STEP_SUMMARY: summaryPath,
            GITHUB_REPOSITORY: REPO,
            GITHUB_SHA: BASE,
            GH_TOKEN: "tok",
          },
          encoding: "utf8",
        },
      );
      expect(mismatch2.status).toBe(1);
      expect(mismatch2.stdout).toContain("enrolment mismatch");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("grant page patch: MUST-1 distinct check names, no output.summary, MUST-2 fork fail-closed, freshness, parity, sign() re-check", async () => {
    const { scratch, patchPath } = applyGrantPagePatchToScratch();
    try {
      // MUST-1: zero output.summary parsing anywhere in the patch
      const patchText = readFileSync(patchPath, "utf8");
      expect(patchText).not.toContain("output.summary");
      expect(patchText).not.toContain("output?.summary");
      expect(patchText).not.toContain("gateOutput");
      expect(patchText).not.toContain("gateSummary");

      const grantMod = await import(
        pathToFileURL(join(scratch, "grant-page-src/grant.js")).href
      );
      // NICE-2: direct constant parity assertions
      expect(grantMod.SDLC_APP_LOGIN).toBe(APP_LOGIN);
      expect(grantMod.NOT_ENROLLED_SUMMARY).toBe(binding.NOT_ENROLLED_SUMMARY);
      expect(grantMod.CONTRACT_GATE_ENROLLED_CHECK).toBe(
        binding.CONTRACT_GATE_ENROLLED_CHECK,
      );
      expect(grantMod.CONTRACT_GATE_NOT_ENROLLED_CHECK).toBe(
        binding.CONTRACT_GATE_NOT_ENROLLED_CHECK,
      );
      for (const v of ENROLMENT_VECTORS) {
        expect(grantMod.classifyEnrollment(v.pr), v.name).toEqual(
          binding.classifyEnrollment(v.pr),
        );
      }

      const jsonRes = (body) => ({ ok: true, json: async () => body });
      const makeCheckRun = (name, overrides = {}) => ({
        id: 10,
        name,
        app: { slug: "github-actions" },
        head_sha: HEAD,
        status: "completed",
        conclusion: "success",
        started_at: "2026-12-22T08:00:00Z",
        completed_at: "2026-12-22T08:01:00Z",
        details_url: `https://github.com/${REPO}/actions/runs/55555/job/777`,
        output: { title: null, summary: null },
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
        created_at: "2026-12-22T08:00:00Z",
        repository: { full_name: REPO },
        pull_requests: [{ number: 120, head: { sha: HEAD } }],
        ...overrides,
      });

      const runPage = async ({
        pull,
        commitMsg = "chore: update\n",
        commitDate = "2026-12-22T07:55:00Z",
        checkRuns,
        wfRun = baseWfRun(),
        timeline = [],
        timelineHandler,
      }) => {
        const requestedCheckUrls = /** @type {string[]} */ ([]);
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
            if (u.includes("/pulls/120/files")) return jsonRes([]);
            if (u.includes("/contents/.sdlc/protected-paths"))
              return jsonRes({
                encoding: "base64",
                content: Buffer.from(".github/workflows/**\n.sdlc/**\n").toString("base64"),
              });
            if (u.includes("/pulls/120")) return jsonRes(pull);
            if (u.includes(`/commits/${HEAD}/check-runs`)) {
              requestedCheckUrls.push(u);
              return jsonRes(checkRuns);
            }
            if (u.includes(`/commits/${HEAD}`))
              return jsonRes({
                sha: HEAD,
                commit: { message: commitMsg, committer: { date: commitDate } },
              });
            if (u.includes("/actions/runs/")) return jsonRes(wfRun);
            if (u.includes("/timeline")) {
              if (timelineHandler) return timelineHandler(u);
              return jsonRes(timeline);
            }
            throw new Error(`unexpected ${u}`);
          },
        });
        await app.start();
        return { app, doc, credsGet, requestedCheckUrls };
      };

      const human = { state: "open", draft: false, ...ENROLMENT_VECTORS[0].pr };
      const enrolledPr = {
        state: "open",
        draft: false,
        ...ENROLMENT_VECTORS.find((v) => v.name === "same-repo human PR on sdlc/ branch").pr,
        body: `Ticket: [${TICKET}](https://linear.app/issue/${TICKET})`,
      };

      // 1. Non-enrolled human PR with contract-gate-not-enrolled (output.summary null): grantable + visible label
      const okHuman = await runPage({
        pull: human,
        checkRuns: { total_count: 1, check_runs: [makeCheckRun("contract-gate-not-enrolled")] },
      });
      expect(okHuman.doc.byId.sign.hidden).toBe(false);
      expect(okHuman.doc.byId.list.children[0].textContent).toContain("not enrolled");
      expect(okHuman.requestedCheckUrls[0]).toContain("check_name=contract-gate-not-enrolled");
      await okHuman.app.sign();
      expect(okHuman.credsGet).toHaveBeenCalledTimes(1);

      // 2. MUST-1: non-enrolled PR with ONLY contract-gate-enrolled run -> REFUSED
      const wrongForHuman = await runPage({
        pull: human,
        checkRuns: { total_count: 1, check_runs: [makeCheckRun("contract-gate-enrolled")] },
      });
      expect(wrongForHuman.doc.byId.sign.hidden).toBe(true);

      // 3. MUST-1: enrolled PR with ONLY contract-gate-not-enrolled run (empty summary) -> REFUSED!
      const wrongForEnrolled = await runPage({
        pull: enrolledPr,
        commitMsg: `feat\n\nTicket: ${TICKET}\n`,
        checkRuns: { total_count: 1, check_runs: [makeCheckRun("contract-gate-not-enrolled")] },
      });
      expect(wrongForEnrolled.doc.byId.sign.hidden).toBe(true);

      // 4. Enrolled PR with valid contract-gate-enrolled run -> grantable (even if summary mentions 'not enrolled')
      const okEnrolled = await runPage({
        pull: enrolledPr,
        commitMsg: `feat\n\nTicket: ${TICKET}\n`,
        checkRuns: {
          total_count: 1,
          check_runs: [
            makeCheckRun("contract-gate-enrolled", {
              output: { title: "SDLC", summary: "mentions not enrolled prose" },
            }),
          ],
        },
      });
      expect(okEnrolled.doc.byId.sign.hidden).toBe(false);
      expect(okEnrolled.requestedCheckUrls[0]).toContain("check_name=contract-gate-enrolled");

      // 5. Freshness: run predating head commit date -> REFUSED
      const staleCommit = await runPage({
        pull: enrolledPr,
        commitMsg: `feat\n\nTicket: ${TICKET}\n`,
        commitDate: "2026-12-22T09:00:00Z",
        checkRuns: { total_count: 1, check_runs: [makeCheckRun("contract-gate-enrolled")] },
      });
      expect(staleCommit.doc.byId.sign.hidden).toBe(true);

      // 6. Freshness: run predating or tying timeline events -> REFUSED
      for (const event of ["head_ref_force_pushed", "base_ref_changed", "renamed"]) {
        const staleTimeline = await runPage({
          pull: human,
          checkRuns: { total_count: 1, check_runs: [makeCheckRun("contract-gate-not-enrolled")] },
          timeline: [{ event, created_at: "2026-12-22T08:30:00Z" }],
        });
        expect(staleTimeline.doc.byId.sign.hidden, event).toBe(true);
      }

      // 6b. R2 tie rule: same-second timestamp tie (evTs === runTs) -> REFUSED
      const tiedTimeline = await runPage({
        pull: human,
        checkRuns: { total_count: 1, check_runs: [makeCheckRun("contract-gate-not-enrolled")] },
        timeline: [{ event: "head_ref_force_pushed", created_at: "2026-12-22T08:00:00Z" }],
      });
      expect(tiedTimeline.doc.byId.sign.hidden).toBe(true);

      // 6c. R2 MUST-1: timeline pagination >100 events (stale event on page 2) -> REFUSED
      const page2Stale = await runPage({
        pull: human,
        checkRuns: { total_count: 1, check_runs: [makeCheckRun("contract-gate-not-enrolled")] },
        timelineHandler: (u) => {
          if (u.includes("page=1")) {
            return jsonRes(Array.from({ length: 100 }, () => ({ event: "commented", created_at: "2026-12-22T07:00:00Z" })));
          }
          return jsonRes([{ event: "head_ref_force_pushed", created_at: "2026-12-22T08:30:00Z" }]);
        },
      });
      expect(page2Stale.doc.byId.sign.hidden).toBe(true);

      // 6d. R2 MUST-1: timeline page cap exceeded (20 full pages) -> REFUSED
      const cappedTimeline = await runPage({
        pull: human,
        checkRuns: { total_count: 1, check_runs: [makeCheckRun("contract-gate-not-enrolled")] },
        timelineHandler: () =>
          jsonRes(Array.from({ length: 100 }, () => ({ event: "commented", created_at: "2026-12-22T07:00:00Z" }))),
      });
      expect(cappedTimeline.doc.byId.sign.hidden).toBe(true);

      // 6e. R2 MUST-1: timeline HTTP 404 fails closed -> REFUSED
      const timeline404 = await runPage({
        pull: human,
        checkRuns: { total_count: 1, check_runs: [makeCheckRun("contract-gate-not-enrolled")] },
        timelineHandler: () => ({ ok: false, status: 404, json: async () => ({}) }),
      });
      expect(timeline404.doc.byId.sign.hidden).toBe(true);

      // 6f. R2 MUST-1: missing runTs -> REFUSED
      const missingRunTs = await runPage({
        pull: human,
        checkRuns: {
          total_count: 1,
          check_runs: [makeCheckRun("contract-gate-not-enrolled", { started_at: "", completed_at: "" })],
        },
        wfRun: baseWfRun({ created_at: "" }),
      });
      expect(missingRunTs.doc.byId.sign.hidden).toBe(true);

      // 6g. R2 NICE-3/4: skipped or cancelled conclusion on expected check name -> REFUSED
      for (const conclusion of ["skipped", "cancelled"]) {
        const badConclusion = await runPage({
          pull: human,
          checkRuns: {
            total_count: 1,
            check_runs: [makeCheckRun("contract-gate-not-enrolled", { conclusion })],
          },
        });
        expect(badConclusion.doc.byId.sign.hidden, conclusion).toBe(true);
      }

      // 7. MUST-2: fork / missing-repo PRs (including app-authored fork) -> REFUSED on grant page
      for (const v of ENROLMENT_VECTORS.filter((x) => x.expected.isFork)) {
        const res = await runPage({
          pull: { state: "open", draft: false, ...v.pr, body: `Ticket: [${TICKET}]` },
          commitMsg: `feat\n\nTicket: ${TICKET}\n`,
          checkRuns: { total_count: 1, check_runs: [makeCheckRun("contract-gate-enrolled")] },
        });
        expect(res.doc.byId.sign.hidden, v.name).toBe(true);
      }

      // 8. TOCTOU: non-enrolled PR flips to sdlc/ before sign() -> aborts BEFORE credentials.get
      const mutable = { ...human, head: { ...human.head } };
      const racePage = await runPage({
        pull: mutable,
        checkRuns: { total_count: 1, check_runs: [makeCheckRun("contract-gate-not-enrolled")] },
      });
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

    const humanPr = { number: 121, state: "open", ...ENROLMENT_VECTORS[0].pr };
    expect(
      evaluatePasskeyGrant(humanPr, [makeGrantComment(121)], auth.credential, REPO, now).valid,
    ).toBe(true);

    const apiPaths = /** @type {string[]} */ ([]);
    const humanRes = await checkPullRequest(
      async (path, method) => {
        apiPaths.push(`${method ?? "GET"} ${path}`);
        if (method) return { id: 99 };
        if (path.includes("/check-runs?")) return { check_runs: [] };
        if (path.includes("/issues/121/comments")) return [makeGrantComment(121)];
        if (path.includes("/pulls/121/files")) return [];
        if (path.includes("/pulls?state=open")) return [humanPr];
        return humanPr;
      },
      REPO,
      121,
      { mode: "passkey", now: () => now, credentialLoader: async () => ({ credential: auth.credential }) },
    );
    expect(humanRes.valid).toBe(true);
    expect(apiPaths.some((p) => p.includes("contract-gate"))).toBe(false);

    const enrolledPr = {
      number: 122,
      state: "open",
      ...ENROLMENT_VECTORS.find((v) => v.name === "same-repo human PR on sdlc/ branch").pr,
    };
    expect(evaluatePasskeyGrant(enrolledPr, [], auth.credential, REPO, now).valid).toBe(false);
  });
});
