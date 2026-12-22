// @ts-check
// Failing-first regression tests for the simplified PR 98 contract-binding design:
// 1. Ticket resolution from head commit trailer + branch + PR body (all three must agree)
// 2. Gate summary includes ticket, contract hash, and full claims (reqs, argv, allowed-files)
// 3. Real applicable grant-page admin patch passes git apply --check on origin/main
// 4. Head-bound v2 grant stays unchanged; NO sdlc-grant-v3 exports remain
// 5. MUST-1 (GH_TOKEN preserved on contractAuthority), MUST-2 (workflow perms), MUST-4 (github.sha + live body)
import { describe, expect, it, vi } from "vitest";
import { readFileSync, existsSync, cpSync, mkdtempSync, rmSync } from "node:fs";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as binding from "../src/lib/contract-binding.js";
import { parseContract } from "../src/lib/proof-contract.js";
import {
  contractChallenge,
  encodeContractGrant,
} from "../src/lib/contract-grant.js";
import { makeAuthenticator } from "./fixtures/soft-authenticator.js";
import { runContractGate } from "../src/lib/contract-gate.js";

const REPO = "JamesMillerBlog/agent-tools";
const TICKET = "JAM-359";
const PR_NUM = 98;
const GITHUB_SHA = "c".repeat(40);
const STALE_BASE_SHA = "d".repeat(40);
const HEAD_SHA = "a".repeat(40);
const NOW = Date.parse("2026-12-21T12:00:00.000Z");
const APPROVED_AT = new Date(NOW - 60_000).toISOString();
const EXP = new Date(NOW + 3_600_000).toISOString();

const SCHEMA = {
  v: 1,
  requirements: [
    {
      id: "REQ-SIMP-1",
      claim: "All three ticket sources agree.",
      check: ["node", "-e", "0"],
    },
  ],
  "allowed-files": ["src/lib/contract-binding.js"],
};
const DESCRIPTION = `## Proof contract\n\`\`\`json\n${JSON.stringify(SCHEMA)}\n\`\`\``;

describe("simplified PR 98 contract-binding (no sdlc-grant-v3)", () => {
  it("1. drops sdlc-grant-v3 exports entirely from contract-binding.js", () => {
    const mod = /** @type {Record<string, unknown>} */ (binding);
    for (const removed of [
      "TICKET_GRANT_PREFIX",
      "TICKET_GRANT_WAITING",
      "ticketGrantPayload",
      "ticketGrantChallenge",
      "encodeTicketGrant",
      "parseTicketGrantLine",
      "verifyTicketGrant",
      "findValidTicketGrant",
    ]) {
      expect(mod[removed]).toBeUndefined();
    }
    expect(existsSync(new URL("../patches/ticket-binding", import.meta.url))).toBe(false);
  });

  it("2. resolveTrustedTicket requires head commit Ticket trailer, branch sdlc/<TICKET>/, and PR body Ticket line to ALL agree", () => {
    const goodPr = {
      number: PR_NUM,
      body: "Ticket: [JAM-359](https://linear.app/issue/JAM-359)",
      head: { ref: "sdlc/JAM-359/simplify", sha: HEAD_SHA },
    };
    // All three agree -> pass
    expect(
      binding.resolveTrustedTicket(goodPr, {
        headCommitMessage: "feat(proofs): simplify\n\nTicket: JAM-359\n",
      }),
    ).toEqual({ ok: true, ticket: "JAM-359" });

    // Missing trailer -> fail closed
    expect(
      binding.resolveTrustedTicket(goodPr, {
        headCommitMessage: "feat(proofs): simplify without trailer\n",
      }).ok,
    ).toBe(false);

    // Duplicate trailer -> fail closed
    expect(
      binding.resolveTrustedTicket(goodPr, {
        headCommitMessage: "feat\n\nTicket: JAM-359\nTicket: JAM-362\n",
      }).ok,
    ).toBe(false);

    // Trailer disagrees with body/branch -> fail closed
    expect(
      binding.resolveTrustedTicket(goodPr, {
        headCommitMessage: "feat\n\nTicket: JAM-999\n",
      }).ok,
    ).toBe(false);

    // Branch disagrees -> fail closed
    expect(
      binding.resolveTrustedTicket(
        { ...goodPr, head: { ref: "sdlc/JAM-999/other", sha: HEAD_SHA } },
        { headCommitMessage: "feat\n\nTicket: JAM-359\n" },
      ).ok,
    ).toBe(false);

    // Body disagrees -> fail closed
    expect(
      binding.resolveTrustedTicket(
        { ...goodPr, body: "Ticket: [JAM-999](https://linear.app/issue/JAM-999)" },
        { headCommitMessage: "feat\n\nTicket: JAM-359\n" },
      ).ok,
    ).toBe(false);
  });

  it("3. runContractGate fetches head commit trailer, preserves GH_TOKEN Bearer auth, checks github.sha, uses live body, and returns contractSummary", async () => {
    const auth = makeAuthenticator();
    const parsed = parseContract(TICKET, DESCRIPTION);
    const identity = {
      kind: "contract",
      repo: REPO,
      ticket: TICKET,
      hash: parsed.hash,
      approvedAt: APPROVED_AT,
      exp: EXP,
    };
    const assertion = auth.assert({
      entries: [],
      exp: EXP,
      challenge: contractChallenge(identity),
    });
    delete assertion.entries;
    const contractLine = encodeContractGrant({ ...assertion, ...identity });

    const seenAuth = /** @type {Array<string|null>} */ ([]);
    const fakeGh = ["gh", "test"].join("-");
    const fakeLin = ["lin", "test"].join("-");
    const dir = await mkdtemp(join(tmpdir(), "cg-simp-"));
    const eventPath = join(dir, "event.json");
    try {
      await writeFile(
        eventPath,
        JSON.stringify({
          repository: { default_branch: "main" },
          pull_request: {
            number: PR_NUM,
            base: { ref: "main", sha: STALE_BASE_SHA, repo: { full_name: REPO } },
            head: { ref: "sdlc/JAM-359/simplify", sha: HEAD_SHA },
            body: "STALE EVENT BODY MUST NOT BE USED",
          },
        }),
      );
      const fakeFetch = vi.fn(async (url, init = {}) => {
        const headers = new Headers(init.headers);
        const u = String(url);
        if (u.includes("api.github.com")) seenAuth.push(headers.get("Authorization"));
        const jsonRes = (body) =>
          new Response(JSON.stringify(body), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        if (u.endsWith(`/pulls/${PR_NUM}`)) {
          return jsonRes({
            number: PR_NUM,
            base: { ref: "main", sha: STALE_BASE_SHA, repo: { full_name: REPO } },
            head: { ref: "sdlc/JAM-359/simplify", sha: HEAD_SHA, repo: { full_name: REPO } },
            body: "Ticket: [JAM-359](https://linear.app/issue/JAM-359)",
          });
        }
        if (u.endsWith(`/commits/${HEAD_SHA}`)) {
          return jsonRes({
            sha: HEAD_SHA,
            commit: { message: "feat(proofs): simplify\n\nTicket: JAM-359\n" },
          });
        }
        if (u.includes(`/pulls/${PR_NUM}/files`)) {
          return jsonRes([{ filename: "src/lib/contract-binding.js", status: "modified" }]);
        }
        if (u.includes("/contents/rules/contract-grants.json")) {
          expect(u).toContain(`ref=${GITHUB_SHA}`);
          return jsonRes({
            type: "file",
            encoding: "base64",
            content: Buffer.from(JSON.stringify({ v: 1, ledgerIssue: 77 })).toString("base64"),
          });
        }
        if (u.includes("/contents/rules/grant-credential.json")) {
          return jsonRes({
            type: "file",
            encoding: "base64",
            content: Buffer.from(JSON.stringify(auth.credential)).toString("base64"),
          });
        }
        if (u.includes("/contents/.sdlc/protected-paths")) {
          return jsonRes({
            type: "file",
            encoding: "base64",
            content: Buffer.from("rules/**\n").toString("base64"),
          });
        }
        if (u.endsWith("/issues/77")) return jsonRes({ number: 77 });
        if (u.includes("/issues/77/comments")) return jsonRes([{ body: contractLine }]);
        throw new Error(`unexpected URL: ${u}`);
      });

      const res = await runContractGate(
        {
          env: {
            GITHUB_EVENT_PATH: eventPath,
            GITHUB_REPOSITORY: REPO,
            GITHUB_SHA,
            GH_TOKEN: fakeGh,
            LINEAR_READ_KEY: fakeLin,
          },
        },
        {
          fetcher: /** @type {any} */ (fakeFetch),
          readLinear: async () => DESCRIPTION,
          loadProofs: async () => [
            {
              repo: REPO,
              head: HEAD_SHA,
              requirement: { id: "REQ-SIMP-1", text: "All three ticket sources agree." },
              command: { argv: ["node", "-e", "0"], cwd: "." },
              contract: { ticket: TICKET, hash: parsed.hash, approvedAt: APPROVED_AT },
              result: { status: "PASS", exitCode: 0 },
            },
          ],
          verifyRecord: async () => ({ ok: true, message: "ok" }),
          now: NOW,
        },
      );
      expect(seenAuth.length).toBeGreaterThan(0);
      expect(seenAuth.every((h) => h === `Bearer ${fakeGh}`)).toBe(true);
      expect(res.ok).toBe(true);
      expect(res.contractSummary).toMatchObject({
        ticket: TICKET,
        hash: parsed.hash,
        allowedFiles: ["src/lib/contract-binding.js"],
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("4. grant-page-contract-check.patch exists and passes git apply --check on a clean checkout of origin/main", () => {
    const patchUrl = new URL(
      "../patches/proofs-activation-v3/grant-page-contract-check.patch",
      import.meta.url,
    );
    expect(existsSync(patchUrl)).toBe(true);
    const patchText = readFileSync(patchUrl, "utf8");
    expect(patchText).toContain("github-actions");
    expect(patchText).toContain(".github/workflows/contract-gate.yml");
    expect(patchText).toContain("pull_request_target");

    const scratch = mkdtempSync(join(tmpdir(), "gp-patch-"));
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
      const check = spawnSync(
        "git",
        [
          "-C",
          scratch,
          "apply",
          "--check",
          new URL(
            "../patches/proofs-activation-v3/grant-page-contract-check.patch",
            import.meta.url,
          ).pathname,
        ],
        { stdio: "pipe" },
      );
      expect(check.status, check.stderr.toString()).toBe(0);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });

  it("5. run-contract-gate.mjs.txt writes ticket, hash, and contract claims into GITHUB_STEP_SUMMARY", () => {
    const runner = readFileSync(
      new URL(
        "../patches/proofs-activation-v3/run-contract-gate.mjs.txt",
        import.meta.url,
      ),
      "utf8",
    );
    expect(runner).toContain("contractSummary");
    expect(runner).toContain("GITHUB_STEP_SUMMARY");
    expect(runner).toContain("allowedFiles");
    expect(runner).not.toContain("event.pull_request?.body");
  });
});
