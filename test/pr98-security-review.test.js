// @ts-check
// Failing-first regression tests for PR 98 security review (/tmp/review-pr98.md).
// Covers MUST-1..5 and NICE-1, 2, 3, 5, 8, 9.
import { describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync, cpSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { makeAuthenticator } from "./fixtures/soft-authenticator.js";
import { generateKeyPair, issueCert } from "../src/lib/attest.js";
import { parseContract, scopeContract } from "../src/lib/proof-contract.js";
import {
  contractChallenge,
  encodeContractGrant,
  parseContractGrant,
} from "../src/lib/contract-grant.js";
import {
  evaluateContractGate,
  extractPrTicket,
} from "../src/lib/contract-gate.js";
import {
  boundedJSON,
  readLinearContract,
} from "../src/lib/contract-authority.js";
import { parseContractRequest } from "../relay/contract-page.js";
import { contractGrantStore } from "../relay/contract-store.js";
import { run as proofRun } from "../src/commands/proof.js";
import { run as preworkRun } from "../src/commands/prework.js";
import { validateRecord } from "../src/lib/proof-record.js";

const REPO = "JamesMillerBlog/agent-tools";
const TICKET = "JAM-362";
const BASE = "b".repeat(40);
const HEAD = "a".repeat(40);
const IMAGE = `sha256:${"c".repeat(64)}`;
const NOW = Date.parse("2026-12-21T12:00:00.000Z");
const APPROVED_AT = new Date(NOW - 60_000).toISOString();

const SCHEMA = {
  v: 1,
  requirements: [
    {
      id: "REQ-CONTRACT-1",
      claim: "PR review comment tags CodeRabbit.",
      check: ["npx", "vitest", "run", "test/pr.test.js"],
    },
  ],
  "allowed-files": ["src/commands/pr.js", "test/**"],
};
const DESCRIPTION = `## Proof contract\n\`\`\`json\n${JSON.stringify(SCHEMA)}\n\`\`\``;

function approvedFixture({
  ticket = TICKET,
  files = [{ filename: "src/commands/pr.js", status: "modified" }],
  recordOverrides = /** @type {any} */ ({}),
  diffEntries = /** @type {any[] | undefined} */ (undefined),
} = {}) {
  const auth = makeAuthenticator();
  const parsed = parseContract(ticket, DESCRIPTION);
  const exp = new Date(NOW + 3_600_000).toISOString();
  const identity = {
    kind: "contract",
    repo: REPO,
    ticket,
    hash: parsed.hash,
    approvedAt: APPROVED_AT,
    exp,
  };
  const assertion = auth.assert({
    entries: [],
    exp,
    challenge: contractChallenge(identity),
  });
  delete assertion.entries;
  const line = encodeContractGrant({ ...assertion, ...identity });
  const record = {
    repo: REPO,
    head: HEAD,
    ticket,
    requirement: {
      id: "REQ-CONTRACT-1",
      text: "PR review comment tags CodeRabbit.",
    },
    command: { argv: ["npx", "vitest", "run", "test/pr.test.js"], cwd: "." },
    contract: { ticket, hash: parsed.hash, approvedAt: APPROVED_AT },
    result: { status: "PASS", exitCode: 0 },
    ...recordOverrides,
  };
  return {
    parsed,
    input: {
      repo: REPO,
      ticket,
      prNumber: 98,
      baseSha: BASE,
      headSha: HEAD,
      files,
      ...(diffEntries ? { diffEntries } : {}),
      now: NOW,
    },
    deps: {
      readLinear: vi.fn(async () => DESCRIPTION),
      authority: vi.fn(async () => ({
        base: BASE,
        credential: auth.credential,
        locked: undefined,
        comments: [{ body: line }],
      })),
      loadProofs: vi.fn(async () => [record]),
      verifyRecord: vi.fn(async () => ({ ok: true, message: "ok" })),
    },
  };
}

describe("PR 98 security review regressions", () => {
  it("MUST-1: API-only markdown files never skip contract gate via fabricated 100644 modes", async () => {
    const f = approvedFixture({
      files: [{ filename: "docs/link.md", status: "added" }],
    });
    f.deps.authority.mockResolvedValue({
      base: BASE,
      credential: {},
      locked: undefined,
      comments: [],
    });
    const res = await evaluateContractGate(f.input, f.deps);
    expect(res.ok).toBe(false);
    expect(res.checks.find((c) => c.name === "contract")?.status).toBe("fail");
  });

  it("MUST-1: scopeContract rejects copied entry missing previous_filename", () => {
    const parsed = parseContract(TICKET, DESCRIPTION);
    const res = scopeContract(parsed.contract, [
      { filename: "src/commands/pr.js", status: "copied" },
    ]);
    expect(res.status).toBe("fail");
    expect(res.message).toMatch(/old path/i);
  });

  it("MUST-1: real git diffEntries with symlink 120000 mode cannot skip docs-only", async () => {
    const f = approvedFixture({
      files: [{ filename: "docs/link.md", status: "added" }],
      diffEntries: [
        {
          status: "A",
          oldMode: "000000",
          newMode: "120000",
          paths: ["docs/link.md"],
        },
      ],
    });
    const res = await evaluateContractGate(f.input, f.deps);
    expect(res.ok).toBe(false);
    expect(res.checks.find((c) => c.name === "contract")?.status).not.toBe(
      "skip",
    );
  });

  it("MUST-2: contract-gate.yml.txt checks default branch before secret step and pins github.sha", () => {
    const wf = readFileSync(
      new URL(
        "../patches/proofs-activation-v3/contract-gate.yml.txt",
        import.meta.url,
      ),
      "utf8",
    );
    expect(wf).not.toContain("ref: ${{ github.event.pull_request.base.ref }}");
    expect(wf).not.toContain("ref: ${{ github.event.pull_request.base.sha }}");
    expect(wf).toContain("github.event.repository.default_branch");
    expect(wf).toContain("ref: ${{ github.sha }}");
    const guardIdx = wf.indexOf("default_branch");
    const secretIdx = wf.indexOf("LINEAR_READ_KEY");
    expect(guardIdx).toBeGreaterThan(-1);
    expect(secretIdx).toBeGreaterThan(guardIdx);
  });

  it("MUST-3: extractPrTicket rejects duplicate Ticket lines, ignores title, and enforces branch binding", () => {
    expect(
      extractPrTicket({
        title: "fix something JAM-362",
        body: "no ticket marker here",
        head: { ref: "sdlc/JAM-362/fix" },
      }),
    ).toBe("");
    expect(
      extractPrTicket({
        title: "",
        body: "Ticket: [JAM-362](https://linear.app/issue/JAM-362)\nTicket: [JAM-999](https://linear.app/issue/JAM-999)",
        head: { ref: "sdlc/JAM-362/fix" },
      }),
    ).toBe("");
    // Body names JAM-362 on branch bound to JAM-999 -> MUST fail
    expect(
      extractPrTicket({
        title: "",
        body: "Ticket: [JAM-362](https://linear.app/issue/JAM-362)",
        head: { ref: "sdlc/JAM-999/other" },
      }),
    ).toBe("");
    // Matching single marker + sdlc/<ticket>/... branch + commit trailer succeeds
    expect(
      extractPrTicket(
        {
          title: "unrelated title",
          body: "Ticket: [JAM-362](https://linear.app/issue/JAM-362)",
          head: { ref: "sdlc/JAM-362/fix-thing" },
        },
        { headCommitMessage: "fix: thing\n\nTicket: JAM-362\n" },
      ),
    ).toBe("JAM-362");
  });

  it("MUST-4: run-contract-gate.mjs.txt wires real loadProofs and verifyRecord and applies cleanly", () => {
    const dir = mkdtempSync(join(tmpdir(), "v3-apply-"));
    try {
      cpSync(
        new URL("../patches/proofs-activation-v3", import.meta.url),
        join(dir, "bundle"),
        { recursive: true },
      );
      const runner = readFileSync(
        join(dir, "bundle/run-contract-gate.mjs.txt"),
        "utf8",
      );
      expect(runner).toContain("runContractGate");
      expect(runner).not.toContain("event.pull_request?.body");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("MUST-5: gate rejects wrong req.check argv, mismatched contract.ticket, and mismatched approvedAt", async () => {
    const badArgv = approvedFixture({
      recordOverrides: { command: { argv: ["true"], cwd: "." } },
    });
    const r1 = await evaluateContractGate(badArgv.input, badArgv.deps);
    expect(r1.ok).toBe(false);
    expect(r1.checks.find((c) => c.name === "proof:REQ-CONTRACT-1")?.message).toMatch(
      /command|argv|check/i,
    );

    const badTicket = approvedFixture({
      recordOverrides: {
        ticket: TICKET,
        contract: {
          ticket: "JAM-999",
          hash: parseContract(TICKET, DESCRIPTION).hash,
          approvedAt: APPROVED_AT,
        },
      },
    });
    const r2 = await evaluateContractGate(badTicket.input, badTicket.deps);
    expect(r2.ok).toBe(false);
    expect(r2.checks.find((c) => c.name === "proof:REQ-CONTRACT-1")?.message).toMatch(
      /ticket/i,
    );

    const badTime = approvedFixture({
      recordOverrides: {
        contract: {
          ticket: TICKET,
          hash: parseContract(TICKET, DESCRIPTION).hash,
          approvedAt: new Date(NOW - 120_000).toISOString(),
        },
      },
    });
    const r3 = await evaluateContractGate(badTime.input, badTime.deps);
    expect(r3.ok).toBe(false);
    expect(r3.checks.find((c) => c.name === "proof:REQ-CONTRACT-1")?.message).toMatch(
      /approvedAt/i,
    );
  });

  it("MUST-5: proof.js forbids CLI --contract-* flags from overriding identity.contract", async () => {
    const ca = generateKeyPair();
    const container = generateKeyPair();
    const cid = createHash("sha256").update(container.publicB64).digest("hex");
    const cert = issueCert({
      caPem: ca.privatePem,
      repo: REPO,
      cid,
      pub: container.publicB64,
      now: NOW,
    });
    const res = await proofRun(
      [
        "run",
        "--req",
        "REQ-CONTRACT-1",
        "--claim",
        "x",
        "--evidence",
        "e",
        "--why",
        "w",
        "--not-covered",
        "n",
        "--source",
        "src/commands/proof.js#L1-L10",
        "--contract-ticket",
        "JAM-999",
        "--contract-hash",
        "f".repeat(64),
        "--contract-approved-at",
        APPROVED_AT,
        "--",
        "node",
        "-e",
        "0",
      ],
      { cwd: ".", env: {}, json: true, stdout: () => {}, stderr: () => {} },
      {
        now: () => NOW,
        readAttestFile: async (/** @type {string} */ p) =>
          p.endsWith(".cert") ? JSON.stringify(cert) : container.privatePem,
        loadAnchor: async () => ca.publicB64,
        repository: async () => ({
          repo: REPO,
          head: HEAD,
          base: BASE,
          image: IMAGE,
          requirements: { "REQ-CONTRACT-1": "text" },
          contract: { ticket: TICKET, hash: "e".repeat(64), approvedAt: APPROVED_AT },
        }),
        privacy: async () => {},
      },
    );
    expect(res.exitCode).toBe(2);
  });

  it("MUST-5: validateRecord rejects non-canonical contract.approvedAt", () => {
    expect(() =>
      validateRecord({
        v: 1,
        requirement: { id: "REQ-1", text: "t" },
        claim: "c",
        repo: REPO,
        head: HEAD,
        image: IMAGE,
        createdAt: NOW,
        command: { argv: ["node", "-v"], cwd: "." },
        contract: {
          ticket: TICKET,
          hash: "e".repeat(64),
          approvedAt: "2026-12-21T11:59:00Z",
        },
        result: {
          exitCode: 0,
          signal: null,
          stdout: "",
          stderr: "",
          truncated: false,
          status: "PASS",
          assertions: [{ field: "exitCode", expected: 0, actual: 0, pass: true }],
        },
        cert: {},
        sig: "x",
      }),
    ).toThrow(/contract/i);
  });

  it("NICE-1: boundedJSON rejects non-JSON Content-Type and readLinearContract rejects archived/trashed", async () => {
    const htmlFetcher = async () =>
      new Response("<html>error</html>", {
        status: 200,
        headers: { "Content-Type": "text/html" },
      });
    await expect(
      boundedJSON("https://api.linear.app/graphql", {}, /** @type {any} */ (htmlFetcher)),
    ).rejects.toThrow();

    const archivedFetcher = async () =>
      new Response(
        JSON.stringify({
          data: {
            issue: {
              identifier: TICKET,
              description: DESCRIPTION,
              archivedAt: "2026-12-20T00:00:00.000Z",
              trashed: false,
            },
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    await expect(
      readLinearContract(TICKET, "fake-key", /** @type {any} */ (archivedFetcher)),
    ).rejects.toThrow(/contract unavailable/);
  });

  it("NICE-2: contract rejects Unicode BiDi override and zero-width chars in claim/check", () => {
    const bidi = `## Proof contract\n\`\`\`json\n${JSON.stringify({
      ...SCHEMA,
      requirements: [
        {
          id: "REQ-CONTRACT-1",
          claim: "Safe \u202e claim",
          check: ["node", "test.js"],
        },
      ],
    })}\n\`\`\``;
    expect(() => parseContract(TICKET, bidi)).toThrow();
    const zwsp = `## Proof contract\n\`\`\`json\n${JSON.stringify({
      ...SCHEMA,
      requirements: [
        {
          id: "REQ-CONTRACT-1",
          claim: "Safe\u200bclaim",
          check: ["node", "test.js"],
        },
      ],
    })}\n\`\`\``;
    expect(() => parseContract(TICKET, zwsp)).toThrow();
  });

  it("NICE-3: parseContractRequest rejects non-canonical exp timestamps", async () => {
    const parsed = parseContract(TICKET, DESCRIPTION);
    const req = {
      repo: REPO,
      ticket: TICKET,
      hash: parsed.hash,
      contract: parsed.contract,
      exp: "2026-12-21T13:00:00Z",
    };
    const fragment = `#${Buffer.from(JSON.stringify(req)).toString("base64url")}`;
    await expect(
      parseContractRequest(fragment, { allowedRepos: [REPO] }, NOW),
    ).rejects.toThrow(/expiry/i);
  });

  it("NICE-5: relay contractGrantStore scans up to 20 pages (matching contractAuthority)", async () => {
    let commentCalls = 0;
    const api = async (_repo, path) => {
      if (path === `/repos/${REPO}`) return { full_name: REPO, default_branch: "main" };
      if (path.includes("/commits/")) return { sha: BASE };
      if (path.includes("/contents/rules/contract-grants.json"))
        return {
          type: "file",
          encoding: "base64",
          content: Buffer.from(JSON.stringify({ v: 1, ledgerIssue: 77 })).toString("base64"),
        };
      if (path.endsWith("/issues/77")) return { number: 77 };
      if (path.includes("/issues/77/comments")) {
        commentCalls++;
        return commentCalls <= 11
          ? Array.from({ length: 100 }, (_, i) => ({ id: commentCalls * 100 + i }))
          : [];
      }
      throw new Error(`unexpected ${path}`);
    };
    const store = contractGrantStore(api);
    const resolved = await store.resolve(REPO);
    expect(resolved.comments.length).toBe(1100);
    expect(commentCalls).toBe(12);
  });

  it("NICE-8: prework rejects JSON ticket exports with result.meta.partial === true", async () => {
    const res = await preworkRun(
      [TICKET, "--repo", REPO, "--file", "-"],
      { env: {}, cwd: ".", stdout() {} },
      {
        readInput: async () =>
          JSON.stringify({
            ok: true,
            result: {
              meta: { partial: true },
              issue: { identifier: TICKET, description: DESCRIPTION },
            },
          }),
        open: async () => {},
        authority: async () => ({ locked: undefined }),
      },
    );
    expect(res.exitCode).toBe(1);
    expect(res.errors.join(" ")).toMatch(/partial/i);
  });

  it("NICE-9: parseContractGrant rejects duplicate JSON keys", () => {
    const dup = `{"kind":"contract","kind":"contract","repo":"${REPO}","ticket":"${TICKET}","hash":"${"e".repeat(64)}","approvedAt":"${APPROVED_AT}","exp":"${APPROVED_AT}","credId":"c","authenticatorData":"a","clientDataJSON":"b","signature":"s"}`;
    const line = `sdlc-contract-grant-v1 ${Buffer.from(dup).toString("base64url")}`;
    expect(() => parseContractGrant(line)).toThrow(/duplicate/i);
  });
});
