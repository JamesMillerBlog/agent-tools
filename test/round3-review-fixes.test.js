// @ts-check
// Failing-first regression tests for Round-3 combined review (/tmp/review-combined-r3.md):
// MUST-1 (no check_run.output.summary; reads head commit Ticket trailer + body + branch),
// MUST-2 (check_name filter, total_count check, no conclusion pre-filter, latest completed success),
// MUST-3 (anchored details_url, fail closed on missing default_branch, base.ref==default, repo match, completed, PR/head binding, pull_request_target only),
// NICE-1 (strict horizontal-whitespace regex, EOL anchor, trailer block only),
// NICE-2 (no GITHUB_SHA fallback, SHA40 live.head.sha, force-push race check),
// NICE-3 (executes patched grant-page-src/grant.js against fake API + re-check before sign),
// NICE-4 (README actions: read, step name cleanup),
// NICE-6 (ticketBranchPrefix / formatTicketTrailer helpers in pr.js).
import { describe, expect, it, vi } from "vitest";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { resolveTrustedTicket } from "../src/lib/contract-binding.js";
import { runContractGate } from "../src/lib/contract-gate.js";
import { makeDocument, GRANT_IDS } from "./fixtures/fake-dom.js";

const REPO = "JamesMillerBlog/agent-tools";
const HEAD = "a".repeat(40);
const BASE = "b".repeat(40);
const TICKET = "JAM-359";

describe("round-3 review fixes", () => {
  it("NICE-1: strict line-anchored regexes and trailer block only", () => {
    const pr = {
      number: 98,
      body: `Ticket: [${TICKET}](https://linear.app/issue/${TICKET})`,
      head: { ref: `sdlc/${TICKET}/fix`, sha: HEAD },
    };
    // Newline after Ticket: must fail
    expect(
      resolveTrustedTicket(pr, { headCommitMessage: `feat\n\nTicket:\n${TICKET}\n` }).ok,
    ).toBe(false);
    // Ticket: in body prose before the trailer block must NOT count
    expect(
      resolveTrustedTicket(pr, {
        headCommitMessage: `feat\n\nTicket: ${TICKET}\n\nMore prose after blank line\n`,
      }).ok,
    ).toBe(false);
    // Trailing garbage on PR body Ticket: line must fail
    expect(
      resolveTrustedTicket(
        { ...pr, body: `Ticket: [${TICKET}](https://linear.app/issue/${TICKET}) extra` },
        { headCommitMessage: `feat\n\nTicket: ${TICKET}\n` },
      ).ok,
    ).toBe(false);
    // Valid trailer in final trailer block passes
    expect(
      resolveTrustedTicket(pr, {
        headCommitMessage: `feat: summary\n\nBody paragraph.\n\nTicket: ${TICKET}\n`,
      }),
    ).toEqual({ ok: true, ticket: TICKET });
  });

  it("NICE-2: runContractGate requires GITHUB_SHA (no fallback) and rejects force-push race", async () => {
    const dir = await mkdtemp(join(tmpdir(), "r3-gate-"));
    const eventPath = join(dir, "event.json");
    try {
      await writeFile(
        eventPath,
        JSON.stringify({
          repository: { default_branch: "main" },
          pull_request: {
            number: 98,
            base: { ref: "main", sha: BASE, repo: { full_name: REPO } },
            head: { ref: `sdlc/${TICKET}/fix`, sha: HEAD },
          },
        }),
      );
      // Missing GITHUB_SHA -> must fail closed immediately (no fallback to base.sha)
      const noSha = await runContractGate(
        {
          env: {
            GITHUB_EVENT_PATH: eventPath,
            GITHUB_REPOSITORY: REPO,
            GH_TOKEN: "tok",
          },
        },
        { fetcher: vi.fn() },
      );
      expect(noSha.ok).toBe(false);
      expect(noSha.checks[0].message).toMatch(/GITHUB_SHA|default/i);

      // Force-push race: live.head.sha !== event.pull_request.head.sha -> fail closed
      const movedHead = "e".repeat(40);
      const fakeFetch = vi.fn(async (url) => {
        const u = String(url);
        if (u.endsWith("/pulls/98")) {
          return new Response(
            JSON.stringify({
              number: 98,
              base: { ref: "main", sha: BASE, repo: { full_name: REPO } },
              head: { ref: `sdlc/${TICKET}/fix`, sha: movedHead },
              body: `Ticket: [${TICKET}](https://linear.app/issue/${TICKET})`,
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        throw new Error(`unexpected ${u}`);
      });
      const race = await runContractGate(
        {
          env: {
            GITHUB_EVENT_PATH: eventPath,
            GITHUB_REPOSITORY: REPO,
            GITHUB_SHA: BASE,
            GH_TOKEN: "tok",
          },
        },
        { fetcher: /** @type {any} */ (fakeFetch) },
      );
      expect(race.ok).toBe(false);
      expect(race.checks[0].message).toMatch(/superseded|head.*moved/i);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("NICE-4: README lists actions: read and contract-gate.yml removes stale v3 merge-grant label", () => {
    const readme = readFileSync(
      new URL("../patches/proofs-activation-v3/README.md", import.meta.url),
      "utf8",
    );
    expect(readme).toContain("actions: read");
    const wf = readFileSync(
      new URL(
        "../patches/proofs-activation-v3/contract-gate.yml.txt",
        import.meta.url,
      ),
      "utf8",
    );
    expect(wf).not.toContain("v3 merge-grant ticket binding");
  });

  it("NICE-6: pr.js exports ticketBranchPrefix and formatTicketTrailer", async () => {
    const prMod = await import("../src/commands/pr.js");
    expect(prMod.ticketBranchPrefix("JAM-359")).toBe("sdlc/JAM-359/");
    expect(prMod.formatTicketTrailer("JAM-359")).toBe("Ticket: JAM-359");
  });

  it("MUST-1,2,3 & NICE-3: executes patched grant-page-src/grant.js against fake API for every attack and valid path", async () => {
    const scratch = mkdtempSync(join(tmpdir(), "r3-gp-"));
    try {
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

      const grantMod = await import(
        pathToFileURL(join(scratch, "grant-page-src/grant.js")).href
      );
      const patchText = readFileSync(patchPath, "utf8");
      // MUST-1: no check_run output.summary reliance
      expect(patchText).not.toContain("output?.summary");
      expect(patchText).not.toContain("contractSummary");

      const makeApp = (fetchImpl) => {
        const doc = makeDocument(GRANT_IDS);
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
            search: `?pr=${encodeURIComponent(REPO)}%2398`,
          },
          credentials: { get: vi.fn() },
          fetch: fetchImpl,
        });
        return { app, doc };
      };

      const jsonRes = (body) => ({ ok: true, json: async () => body });
      const basePull = (overrides = {}) => ({
        title: "Test PR",
        state: "open",
        draft: false,
        body: `Ticket: [${TICKET}](https://linear.app/issue/${TICKET})`,
        head: { sha: HEAD, ref: `sdlc/${TICKET}/fix`, repo: { full_name: REPO } },
        base: { ref: "main", repo: { full_name: REPO, default_branch: "main" } },
        ...overrides,
      });
      const baseCheckRun = (overrides = {}) => ({
        id: 2,
        name: "contract-gate-enrolled",
        app: { slug: "github-actions" },
        head_sha: HEAD,
        status: "completed",
        conclusion: "success",
        started_at: "2026-12-21T12:00:00Z",
        completed_at: "2026-12-21T12:01:00Z",
        details_url: `https://github.com/${REPO}/actions/runs/12345/job/678`,
        ...overrides,
      });
      const baseWfRun = (overrides = {}) => ({
        id: 12345,
        event: "pull_request_target",
        path: ".github/workflows/contract-gate.yml",
        status: "completed",
        conclusion: "success",
        head_branch: "main",
        head_sha: HEAD,
        created_at: "2026-12-21T12:00:00Z",
        repository: { full_name: REPO },
        pull_requests: [{ number: 98, head: { sha: HEAD } }],
        ...overrides,
      });

      const runCase = async ({
        pull = basePull(),
        commitMsg = `feat\n\nTicket: ${TICKET}\n`,
        checkRuns = { total_count: 1, check_runs: [baseCheckRun()] },
        wfRun = baseWfRun(),
      } = {}) => {
        const urls = [];
        const { app, doc } = makeApp(async (url) => {
          urls.push(String(url));
          if (String(url).includes("/pulls/98/files")) return jsonRes([]);
          if (String(url).includes("/contents/.sdlc/protected-paths"))
            return jsonRes({
              encoding: "base64",
              content: Buffer.from(".github/workflows/**\n.sdlc/**\n").toString("base64"),
            });
          if (String(url).includes("/pulls/98")) return jsonRes(pull);
          if (String(url).includes(`/commits/${HEAD}/check-runs`)) return jsonRes(checkRuns);
          if (String(url).includes(`/commits/${HEAD}`))
            return jsonRes({ sha: HEAD, commit: { message: commitMsg } });
          if (String(url).includes("/actions/runs/")) return jsonRes(wfRun);
          if (String(url).includes("/timeline")) return jsonRes([]);
          throw new Error(`unexpected ${url}`);
        });
        await app.start();
        return { app, doc, urls };
      };

      // Valid case: offers signing and displays ticket
      const good = await runCase();
      expect(good.doc.byId.sign.hidden).toBe(false);
      expect(good.urls.some((u) => u.includes("check_name=contract-gate-enrolled"))).toBe(true);
      expect(good.doc.byId.list.children[0].textContent).toContain(TICKET);

      // MUST-2: stale success #1 + newer failure #2 -> MUST refuse signing
      const stale = await runCase({
        checkRuns: {
          total_count: 2,
          check_runs: [
            baseCheckRun({ id: 1, conclusion: "success", completed_at: "2026-12-21T11:00:00Z" }),
            baseCheckRun({ id: 2, conclusion: "failure", completed_at: "2026-12-21T12:00:00Z" }),
          ],
        },
      });
      expect(stale.doc.byId.sign.hidden).toBe(true);

      // MUST-2: total_count > returned -> MUST refuse signing
      const truncated = await runCase({
        checkRuns: { total_count: 101, check_runs: [baseCheckRun()] },
      });
      expect(truncated.doc.byId.sign.hidden).toBe(true);

      // MUST-3: missing default_branch -> refuse
      const noDefault = await runCase({
        pull: basePull({ base: { ref: "main", repo: { full_name: REPO } } }),
      });
      expect(noDefault.doc.byId.sign.hidden).toBe(true);

      // MUST-3: wrong base.ref -> refuse
      const wrongBase = await runCase({
        pull: basePull({ base: { ref: "dev", repo: { full_name: REPO, default_branch: "main" } } }),
      });
      expect(wrongBase.doc.byId.sign.hidden).toBe(true);

      // MUST-3: foreign details_url -> refuse
      const badUrl = await runCase({
        checkRuns: {
          total_count: 1,
          check_runs: [baseCheckRun({ details_url: "https://evil.example/actions/runs/12345" })],
        },
      });
      expect(badUrl.doc.byId.sign.hidden).toBe(true);

      // MUST-3: workflow_run rejected (pull_request_target only)
      const wfRunEvent = await runCase({
        wfRun: baseWfRun({ event: "workflow_run" }),
      });
      expect(wfRunEvent.doc.byId.sign.hidden).toBe(true);

      // MUST-3: wfRun wrong repo -> refuse
      const wrongRepo = await runCase({
        wfRun: baseWfRun({ repository: { full_name: "evil/other" } }),
      });
      expect(wrongRepo.doc.byId.sign.hidden).toBe(true);

      // MUST-3: wfRun not completed -> refuse
      const incomplete = await runCase({
        wfRun: baseWfRun({ status: "in_progress" }),
      });
      expect(incomplete.doc.byId.sign.hidden).toBe(true);

      // MUST-3: wfRun not bound to PR/head -> refuse
      const unbound = await runCase({
        wfRun: baseWfRun({ head_sha: "f".repeat(40), pull_requests: [{ number: 99, head: { sha: HEAD } }] }),
      });
      expect(unbound.doc.byId.sign.hidden).toBe(true);

      // MUST-1: commit trailer disagrees with PR body -> refuse
      const badTicket = await runCase({
        commitMsg: "feat\n\nTicket: JAM-999\n",
      });
      expect(badTicket.doc.byId.sign.hidden).toBe(true);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });
});
