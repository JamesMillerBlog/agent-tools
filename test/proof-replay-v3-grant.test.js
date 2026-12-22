// @ts-check
// End-to-end integration tests for PR 108 with PR 98's v3 merge-grant ticket binding
// (src/lib/contract-binding.js @ b334d37) and combined-review MUST-2 / NICE-1.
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
  encodeTicketGrant,
  loadApprovedContract,
  resolveTrustedTicket,
  TICKET_GRANT_WAITING,
  ticketGrantChallenge,
} from "../src/lib/contract-binding.js";
import { prepareReplayInputs } from "../src/lib/proof-replay-prepare.js";

const REPO = "JamesMillerBlog/agent-tools";
const TICKET = "JAM-359";
const TRUSTED_SHA = "b".repeat(40);
const HEAD = "a".repeat(40);
const OTHER_HEAD = "9".repeat(40);
const IMAGE = `sha256:${"c".repeat(64)}`;
const NOW = Date.parse("2026-12-21T12:00:00.000Z");
const APPROVED_AT = new Date(NOW - 60_000).toISOString();
const EXP = new Date(NOW + 600_000).toISOString();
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

function makeV3GrantLine(auth, { pr = 108, sha = HEAD, ticket = TICKET, contractHash }) {
  return encodeTicketGrant(
    {
      kind: "grant-v3",
      repo: REPO,
      pr,
      sha,
      ticket,
      contractHash,
      approvedAt: APPROVED_AT,
      exp: EXP,
    },
    auth,
  );
}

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

describe("PR 108 v3 merge-grant ticket binding (contract-binding.js @ b334d37)", () => {
  it("returns TICKET_GRANT_WAITING when no valid v3 grant comment exists", () => {
    const auth = makeAuthenticator();
    const res = resolveTrustedTicket(makePr(), {
      comments: [],
      credential: auth.credential,
      now: NOW,
    });
    expect(res.ok).toBe(false);
    expect(res.reason).toBe(TICKET_GRANT_WAITING);
  });

  it("passes end to end when a valid v3 grant binds repo, pr, head sha, ticket, and contract hash", async () => {
    const auth = makeAuthenticator();
    const parsed = parseContract(TICKET, DESCRIPTION);
    const grantLine = makeV3GrantLine(auth, { contractHash: parsed.hash });
    const ticketRes = resolveTrustedTicket(makePr(), {
      comments: [{ body: grantLine }],
      credential: auth.credential,
      now: NOW,
    });
    expect(ticketRes.ok).toBe(true);
    expect(ticketRes.ticket).toBe(TICKET);
    expect(ticketRes.contractHash).toBe(parsed.hash);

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
    expect(contractResult.hash).toBe(ticketRes.contractHash);

    const dir = await mkdtemp(join(tmpdir(), "sdlc-v3-grant-"));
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

  it("rejects grant for another head SHA, another ticket, or hint disagreement", () => {
    const auth = makeAuthenticator();
    const parsed = parseContract(TICKET, DESCRIPTION);

    // Grant for another head SHA -> waiting (not valid for this head)
    const wrongHeadLine = makeV3GrantLine(auth, { sha: OTHER_HEAD, contractHash: parsed.hash });
    const wrongHead = resolveTrustedTicket(makePr(TICKET, HEAD), {
      comments: [{ body: wrongHeadLine }],
      credential: auth.credential,
      now: NOW,
    });
    expect(wrongHead.ok).toBe(false);
    expect(wrongHead.reason).toBe(TICKET_GRANT_WAITING);

    // Hint disagreement (PR body/branch says JAM-359, grant says JAM-999) -> FAIL
    const wrongTicketLine = makeV3GrantLine(auth, { ticket: "JAM-999", contractHash: parsed.hash });
    const wrongTicket = resolveTrustedTicket(makePr(TICKET, HEAD), {
      comments: [{ body: wrongTicketLine }],
      credential: auth.credential,
      now: NOW,
    });
    expect(wrongTicket.ok).toBe(false);
    expect(wrongTicket.reason).toMatch(/disagree/i);
  });

  it("combined-review MUST-2 & NICE-1: workflow grants read permissions, passes defaultBranch, reads grant comments/credential, checks waiting state, and uses verified head_sha", async () => {
    const wfText = await readFile(join(process.cwd(), "patches/proof-replay/proof-replay.yml.txt"), "utf8");
    const wf = parse(wfText);
    expect(wf.permissions).toEqual({
      contents: "read",
      checks: "read",
      "pull-requests": "read",
      issues: "read",
      actions: "read",
    });
    expect(wfText).toContain("defaultBranch");
    expect(wfText).toContain("TICKET_GRANT_WAITING");
    expect(wfText).toContain("rules/grant-credential.json");
    expect(wfText).toContain("issues/${prNumber}/comments");
    expect(wfText).toContain("headSha: process.env.PR_HEAD_SHA");
    expect(wfText).toContain("ticketRes.contractHash !== contractResult.hash");
  });
});
