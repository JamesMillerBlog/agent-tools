// @ts-check
// Failing-first regression tests for combined review (/tmp/review-combined.md):
// MUST-1, MUST-2, MUST-3 (v3 merge grant ticket binding), MUST-4, NICE-1, NICE-7.
import { describe, expect, it, vi } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { makeAuthenticator } from "./fixtures/soft-authenticator.js";
import { parseContract } from "../src/lib/proof-contract.js";
import {
  contractChallenge,
  encodeContractGrant,
} from "../src/lib/contract-grant.js";
import {
  encodeTicketGrant,
  resolveTrustedTicket,
  TICKET_GRANT_WAITING,
  verifyTicketGrant,
} from "../src/lib/contract-binding.js";
import { runContractGate } from "../src/lib/contract-gate.js";
import { buildChallenge, encodeGrant } from "../src/lib/grant.js";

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
      id: "REQ-TICKET-1",
      claim: "Merge grant binds ticket and contract hash.",
      check: ["node", "-e", "0"],
    },
  ],
  "allowed-files": ["src/lib/contract-binding.js"],
};
const DESCRIPTION = `## Proof contract\n\`\`\`json\n${JSON.stringify(SCHEMA)}\n\`\`\``;

function makeV3Grant({
  ticket = TICKET,
  hash = parseContract(TICKET, DESCRIPTION).hash,
  sha = HEAD_SHA,
  pr = PR_NUM,
  repo = REPO,
} = {}) {
  const auth = makeAuthenticator();
  const payload = {
    kind: "grant-v3",
    repo,
    pr,
    sha,
    ticket,
    contractHash: hash,
    approvedAt: APPROVED_AT,
    exp: EXP,
  };
  const line = encodeTicketGrant(payload, auth);
  return { auth, line, payload };
}

describe("combined review fixes (MUST-1..4, NICE-1, NICE-7)", () => {
  it("MUST-3: v3 merge grant binds (repo, pr, sha, ticket, contractHash, exp) and head-only v2 grant cannot satisfy ticket binding", () => {
    const g = makeV3Grant();
    const verdict = verifyTicketGrant(
      g.line,
      g.auth.credential,
      { repo: REPO, pr: PR_NUM, sha: HEAD_SHA },
      NOW,
    );
    expect(verdict.valid).toBe(true);
    expect(verdict.ticket).toBe(TICKET);
    expect(verdict.contractHash).toBe(g.payload.contractHash);

    // A head-only sdlc-grant-v2 line must NEVER satisfy resolveTrustedTicket.
    const entries = [{ repo: REPO, pr: PR_NUM, sha: HEAD_SHA }];
    const v2Challenge = createHash("sha256")
      .update(buildChallenge(entries, EXP))
      .digest("base64url");
    const v2Assertion = g.auth.assert({ entries, exp: EXP, challenge: v2Challenge });
    const v2Line = encodeGrant({
      entries,
      exp: EXP,
      credId: v2Assertion.credId,
      authenticatorData: v2Assertion.authenticatorData,
      clientDataJSON: v2Assertion.clientDataJSON,
      signature: v2Assertion.signature,
    });
    const noV3 = resolveTrustedTicket(
      {
        number: PR_NUM,
        base: { repo: { full_name: REPO } },
        head: { sha: HEAD_SHA, ref: "sdlc/JAM-359/feat" },
        body: `Ticket: [JAM-359](https://linear.app/issue/JAM-359)`,
      },
      {
        comments: [{ body: v2Line }],
        credential: g.auth.credential,
        now: NOW,
      },
    );
    expect(noV3.ok).toBe(false);
    expect(noV3.reason).toContain(TICKET_GRANT_WAITING);
  });

  it("MUST-3: body/branch hints that disagree with the signed v3 grant ticket fail closed", () => {
    const g = makeV3Grant({ ticket: "JAM-359" });
    const wrongBody = resolveTrustedTicket(
      {
        number: PR_NUM,
        base: { repo: { full_name: REPO } },
        head: { sha: HEAD_SHA, ref: "sdlc/JAM-359/feat" },
        body: "Ticket: [JAM-999](https://linear.app/issue/JAM-999)",
      },
      { comments: [{ body: g.line }], credential: g.auth.credential, now: NOW },
    );
    expect(wrongBody.ok).toBe(false);
    expect(wrongBody.reason).toMatch(/disagree|mismatch|does not match/i);

    const bothWrong = resolveTrustedTicket(
      {
        number: PR_NUM,
        base: { repo: { full_name: REPO } },
        head: { sha: HEAD_SHA, ref: "sdlc/JAM-999/feat" },
        body: "Ticket: [JAM-999](https://linear.app/issue/JAM-999)",
      },
      { comments: [{ body: g.line }], credential: g.auth.credential, now: NOW },
    );
    expect(bothWrong.ok).toBe(false);
    expect(bothWrong.reason).toMatch(/disagree/i);

    const wrongBranch = resolveTrustedTicket(
      {
        number: PR_NUM,
        base: { repo: { full_name: REPO } },
        head: { sha: HEAD_SHA, ref: "sdlc/JAM-999/feat" },
        body: "Ticket: [JAM-359](https://linear.app/issue/JAM-359)",
      },
      { comments: [{ body: g.line }], credential: g.auth.credential, now: NOW },
    );
    expect(wrongBranch.ok).toBe(false);
    expect(wrongBranch.reason).toMatch(/disagree|mismatch|does not match/i);

    const matching = resolveTrustedTicket(
      {
        number: PR_NUM,
        base: { repo: { full_name: REPO } },
        head: { sha: HEAD_SHA, ref: "sdlc/JAM-359/feat" },
        body: "Ticket: [JAM-359](https://linear.app/issue/JAM-359)",
      },
      { comments: [{ body: g.line }], credential: g.auth.credential, now: NOW },
    );
    expect(matching).toMatchObject({
      ok: true,
      ticket: "JAM-359",
      contractHash: g.payload.contractHash,
    });
  });

  it("MUST-1 & NICE-7: runContractGate executes real contractAuthority with authenticated GH_TOKEN (not overwritten by opts.api)", async () => {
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

    const seenAuthHeaders = /** @type {Array<string|null>} */ ([]);
    const dir = await mkdtemp(join(tmpdir(), "cg-real-"));
    const eventPath = join(dir, "event.json");
    try {
      await writeFile(
        eventPath,
        JSON.stringify({
          repository: { default_branch: "main" },
          pull_request: {
            number: PR_NUM,
            base: {
              ref: "main",
              sha: STALE_BASE_SHA,
              repo: { full_name: REPO },
            },
            head: { ref: "sdlc/JAM-359/feat", sha: HEAD_SHA },
            body: "STALE EVENT BODY MUST NOT BE USED",
          },
        }),
      );
      const fakeFetch = vi.fn(async (url, init = {}) => {
        const headers = new Headers(init.headers);
        const u = String(url);
        if (u.includes("api.github.com")) {
          seenAuthHeaders.push(headers.get("Authorization"));
        }
        const jsonRes = (body) =>
          new Response(JSON.stringify(body), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        if (u.endsWith(`/pulls/${PR_NUM}`)) {
          return jsonRes({
            number: PR_NUM,
            base: {
              ref: "main",
              sha: STALE_BASE_SHA,
              repo: { full_name: REPO },
            },
            head: { ref: "sdlc/JAM-359/feat", sha: HEAD_SHA },
            body: "Ticket: [JAM-359](https://linear.app/issue/JAM-359)",
          });
        }
        if (u.includes(`/pulls/${PR_NUM}/files`)) {
          return jsonRes([
            { filename: "src/lib/contract-binding.js", status: "modified" },
          ]);
        }
        if (u.includes("/contents/rules/contract-grants.json")) {
          expect(u).toContain(`ref=${GITHUB_SHA}`);
          return jsonRes({
            type: "file",
            encoding: "base64",
            content: Buffer.from(
              JSON.stringify({ v: 1, ledgerIssue: 77 }),
            ).toString("base64"),
          });
        }
        if (u.includes("/contents/rules/grant-credential.json")) {
          return jsonRes({
            type: "file",
            encoding: "base64",
            content: Buffer.from(JSON.stringify(auth.credential)).toString(
              "base64",
            ),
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
        if (u.includes("/issues/77/comments")) {
          return jsonRes([{ body: contractLine }]);
        }
        if (u.includes(`/issues/${PR_NUM}/comments`)) {
          return jsonRes([]);
        }
        throw new Error(`unexpected URL: ${u}`);
      });

      const fakeGh = ["gh", "test"].join("-");
      const fakeLin = ["lin", "test"].join("-");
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
              requirement: {
                id: "REQ-TICKET-1",
                text: "Merge grant binds ticket and contract hash.",
              },
              command: { argv: ["node", "-e", "0"], cwd: "." },
              contract: {
                ticket: TICKET,
                hash: parsed.hash,
                approvedAt: APPROVED_AT,
              },
              result: { status: "PASS", exitCode: 0 },
            },
          ],
          verifyRecord: async () => ({ ok: true, message: "ok" }),
          now: NOW,
        },
      );
      // Every single GitHub API call must carry the synthetic Bearer token!
      expect(seenAuthHeaders.length).toBeGreaterThan(0);
      expect(seenAuthHeaders.every((h) => h === `Bearer ${fakeGh}`)).toBe(
        true,
      );
      // No v3 merge grant comment on PR yet -> must report waiting for grant, not pass.
      expect(res.ok).toBe(false);
      expect(res.checks.find((c) => c.name === "contract")?.message).toContain(
        TICKET_GRANT_WAITING,
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("MUST-2 & MUST-4: contract-gate.yml.txt checks out github.sha and declares full read-only permissions; run-contract-gate ignores stale event body", () => {
    const wf = readFileSync(
      new URL(
        "../patches/proofs-activation-v3/contract-gate.yml.txt",
        import.meta.url,
      ),
      "utf8",
    );
    expect(wf).toContain("ref: ${{ github.sha }}");
    expect(wf).not.toContain("ref: ${{ github.event.pull_request.base.sha }}");
    for (const perm of [
      "contents: read",
      "issues: read",
      "pull-requests: read",
      "actions: read",
    ]) {
      expect(wf).toContain(perm);
    }
    const runner = readFileSync(
      new URL(
        "../patches/proofs-activation-v3/run-contract-gate.mjs.txt",
        import.meta.url,
      ),
      "utf8",
    );
    expect(runner).not.toContain("event.pull_request?.body");
  });

  it("MUST-3 admin bundle: patches/ticket-binding exists with README, grant-v3 patch, and recheck template", () => {
    const base = new URL("../patches/ticket-binding/", import.meta.url);
    for (const f of [
      "README.md",
      "grant-v3.patch",
      "grant-page-v3.md",
      "recheck-ticket-binding.yml.txt",
    ]) {
      expect(existsSync(new URL(f, base))).toBe(true);
    }
  });
});
