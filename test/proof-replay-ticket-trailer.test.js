// @ts-check
// Integration tests for PR 108 using PR 98's simplified ticket binding
// (src/lib/contract-binding.js @ f1318df): head-commit Ticket: trailer + branch + PR body
// must all agree. Zero references to sdlc-grant-v3, TICKET_GRANT_WAITING, contract preview,
// or recheck-ticket-binding.
import { describe, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";
import { makeAuthenticator } from "./fixtures/soft-authenticator.js";
import { generateKeyPair, issueCert } from "../src/lib/attest.js";
import { evaluateResult, recorderKey, signRecord } from "../src/lib/proof-record.js";
import { parseContract } from "../src/lib/proof-contract.js";
import { contractChallenge, encodeContractGrant } from "../src/lib/contract-grant.js";
import {
  loadApprovedContract,
  resolveTrustedTicket,
} from "../src/lib/contract-binding.js";
import { prepareReplayInputs } from "../src/lib/proof-replay-prepare.js";

const REPO = "JamesMillerBlog/agent-tools";
const TICKET = "JAM-359";
const TRUSTED_SHA = "b".repeat(40);
const HEAD = "a".repeat(40);
const IMAGE = `sha256:${"c".repeat(64)}`;
const NOW = Date.parse("2026-12-21T12:00:00.000Z");
const APPROVED_AT = new Date(NOW - 60_000).toISOString();
const EXP = new Date(NOW + 3_600_000).toISOString();
const CHECK = ["node", "-e", "process.stdout.write('ok' + String.fromCharCode(10))"];
const SCHEMA = {
  v: 1,
  requirements: [{ id: "REQ-PROOF-4", claim: "Exact argv runs in docker.", check: CHECK }],
  "allowed-files": ["src/lib/proof-replay-*.js"],
};
const DESCRIPTION = `## Proof contract\n\`\`\`json\n${JSON.stringify(SCHEMA)}\n\`\`\``;

const ca = generateKeyPair();
const container = generateKeyPair();
const cert = issueCert({
  caPem: ca.privatePem,
  repo: REPO,
  cid: "e".repeat(64),
  pub: container.publicB64,
  now: NOW,
});
const key = recorderKey(container.privatePem, cert, REPO, ca.publicB64, NOW);

function makeContractFetcher(auth, parsed) {
  const identity = {
    kind: "contract",
    repo: REPO,
    ticket: TICKET,
    hash: parsed.hash,
    approvedAt: APPROVED_AT,
    exp: EXP,
  };
  const assertion = auth.assert({ entries: [], exp: EXP, challenge: contractChallenge(identity) });
  delete assertion.entries;
  const line = encodeContractGrant({ ...assertion, ...identity });
  return vi.fn(async (url) => {
    const u = String(url);
    const jsonRes = (body) =>
      new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
    if (u === "https://api.linear.app/graphql") {
      return jsonRes({ data: { issue: { identifier: TICKET, description: DESCRIPTION, archivedAt: null, trashed: false } } });
    }
    if (u.includes("/contents/rules/contract-grants.json")) {
      return jsonRes({ type: "file", encoding: "base64", content: Buffer.from(JSON.stringify({ v: 1, ledgerIssue: 77 })).toString("base64") });
    }
    if (u.includes("/contents/rules/grant-credential.json")) {
      return jsonRes({ type: "file", encoding: "base64", content: Buffer.from(JSON.stringify(auth.credential)).toString("base64") });
    }
    if (u.includes("/contents/.sdlc/protected-paths")) {
      return jsonRes({ type: "file", encoding: "base64", content: Buffer.from(".github/workflows/**\n").toString("base64") });
    }
    if (u.endsWith("/issues/77")) return jsonRes({ number: 77 });
    if (u.includes("/issues/77/comments")) return jsonRes([{ body: line, createdAt: APPROVED_AT }]);
    throw new Error(`unexpected URL: ${u}`);
  });
}

function makePr(ticket = TICKET, sha = HEAD) {
  return {
    number: 108,
    base: { ref: "main", sha: TRUSTED_SHA, repo: { full_name: REPO } },
    head: { ref: `sdlc/${ticket}/proof-replay`, sha, repo: { full_name: REPO } },
    body: `<!-- sdlc:pr v1 -->\nTicket: [${ticket}]\n<!-- /sdlc:pr -->\n`,
  };
}

describe("PR 108 commit-trailer ticket binding (contract-binding.js @ f1318df)", () => {
  it("fails closed when headCommitMessage is missing or lacks Ticket trailer", () => {
    expect(resolveTrustedTicket(makePr(), {}).ok).toBe(false);
    expect(resolveTrustedTicket(makePr(), { headCommitMessage: "feat: no trailer" }).ok).toBe(false);
  });

  it("fails closed on mismatch between commit trailer, PR body, and branch", () => {
    const mismatch = resolveTrustedTicket(makePr(TICKET), {
      headCommitMessage: "feat: x\n\nTicket: JAM-999\n",
    });
    expect(mismatch.ok).toBe(false);
    expect(mismatch.reason).toMatch(/mismatch/i);
  });

  it("passes end to end when commit trailer, PR body, and branch all agree", async () => {
    const ticketRes = resolveTrustedTicket(makePr(TICKET), {
      headCommitMessage: `feat(proofs): replay\n\nTicket: ${TICKET}\n`,
    });
    expect(ticketRes).toEqual({ ok: true, ticket: TICKET });

    const auth = makeAuthenticator();
    const parsed = parseContract(TICKET, DESCRIPTION);
    const fetcher = makeContractFetcher(auth, parsed);
    const contractResult = await loadApprovedContract(
      {
        repo: REPO,
        ticket: ticketRes.ticket,
        trustedSha: TRUSTED_SHA,
        baseRef: "main",
        defaultBranch: "main",
        linearKey: "lin-key",
        githubToken: "gh-token",
        now: NOW,
      },
      { fetcher },
    );

    const dir = await mkdtemp(join(tmpdir(), "sdlc-trailer-"));
    try {
      const rec = signRecord(
        {
          v: 1,
          requirement: { id: "REQ-PROOF-4", text: "Exact argv runs in docker." },
          claim: "Exact argv runs in docker.",
          repo: REPO,
          head: HEAD,
          image: IMAGE,
          createdAt: NOW,
          command: { argv: CHECK, cwd: "." },
          result: evaluateResult({ exitCode: 0, stdout: "ok\n", stderr: "", signal: null }),
          contract: { ticket: TICKET, hash: parsed.hash, approvedAt: APPROVED_AT },
          cert,
        },
        key,
      );
      const prep = await prepareReplayInputs(
        {
          repo: REPO,
          contractResult,
          recordsDir: dir,
          recordUrls: [`https://github.com/${REPO}/blob/${TRUSTED_SHA}/108/r4.json`],
          headSha: HEAD,
        },
        { downloadRecord: async () => rec },
      );
      expect(prep.ok).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("workflow fetches head commit message via API, passes headCommitMessage to resolveTrustedTicket, and contains zero v3/preview/recheck refs", async () => {
    const wfText = await readFile(join(process.cwd(), "patches/proof-replay/proof-replay.yml.txt"), "utf8");
    const wf = parse(wfText);
    expect(wf.permissions).toEqual({
      contents: "read",
      checks: "read",
      "pull-requests": "read",
      issues: "read",
      actions: "read",
    });
    expect(wfText).toContain("/commits/${headSha}");
    expect(wfText).toContain("headCommitMessage");
    expect(wfText).toContain("resolveTrustedTicket(pr, { headCommitMessage })");
    expect(wfText).not.toMatch(/sdlc-grant-v3|TICKET_GRANT_WAITING|recheck-ticket-binding|contract\.preview/i);
  });
});
