// @ts-check
import { describe, expect, it, vi } from "vitest";
import { makeAuthenticator } from "./fixtures/soft-authenticator.js";
import { parseContract } from "../src/lib/proof-contract.js";
import {
  contractChallenge,
  encodeContractGrant,
} from "../src/lib/contract-grant.js";
import { evaluateContractGate } from "../src/lib/contract-gate.js";

const REPO = "JamesMillerBlog/agent-tools";
const TICKET = "JAM-362";
const BASE = "b".repeat(40);
const HEAD = "a".repeat(40);
const NOW = Date.parse("2026-12-21T12:00:00.000Z");

const CONTRACT_SCHEMA = {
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

const DESCRIPTION = `PR 95 ticket description.\n\n## Proof contract\n\`\`\`json\n${JSON.stringify(CONTRACT_SCHEMA, null, 2)}\n\`\`\`\n\nIgnored prose outside block.`;

const PR95_FILES = [
  { filename: "src/commands/pr.js", status: "modified" },
  { filename: "test/pr.test.js", status: "modified" },
];

function makeApprovedFixture({
  description = DESCRIPTION,
  files = PR95_FILES,
  overrideHash = /** @type {string | null} */ (null),
  proofHash = /** @type {string | null} */ (null),
  proofStatus = "PASS",
  sigValid = true,
  comments = /** @type {any[] | null} */ (null),
} = {}) {
  const auth = makeAuthenticator();
  const parsed = parseContract(TICKET, description);
  const grantHash = overrideHash ?? parsed.hash;
  const approvedAt = new Date(NOW - 60_000).toISOString();
  const exp = new Date(NOW + 3_600_000).toISOString();
  const identity = {
    kind: "contract",
    repo: REPO,
    ticket: TICKET,
    hash: grantHash,
    approvedAt,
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
    ticket: TICKET,
    requirement: {
      id: "REQ-CONTRACT-1",
      text: "PR review comment tags CodeRabbit.",
    },
    command: { argv: ["npx", "vitest", "run", "test/pr.test.js"], cwd: "." },
    contract: {
      ticket: TICKET,
      hash: proofHash ?? parsed.hash,
      approvedAt,
    },
    result: { status: proofStatus, exitCode: proofStatus === "PASS" ? 0 : 1 },
  };

  return {
    parsed,
    approvedAt,
    input: {
      repo: REPO,
      ticket: TICKET,
      prNumber: 95,
      baseSha: BASE,
      headSha: HEAD,
      files,
      now: NOW,
    },
    deps: {
      readLinear: vi.fn(async () => description),
      authority: vi.fn(async () => ({
        base: BASE,
        credential: auth.credential,
        locked: undefined,
        comments: comments ?? [{ body: line }],
      })),
      loadProofs: vi.fn(async () => [record]),
      verifyRecord: vi.fn(async () => ({
        ok: sigValid,
        message: sigValid ? "ok" : "invalid signature",
      })),
    },
  };
}

/** @param {{checks: Array<{name:string,status:string,message:string}>}} result @param {string} name */
const findCheck = (result, name) =>
  result.checks.find((check) => check.name === name);

describe("contract gate on PR-95-shaped event (JAM-362)", () => {
  it("unapproved ticket fails with the pre-work message", async () => {
    const f = makeApprovedFixture({ comments: [] });
    const result = await evaluateContractGate(f.input, f.deps);
    expect(result.ok).toBe(false);
    expect(result.exitCode).toBe(1);
    expect(findCheck(result, "contract")).toMatchObject({
      status: "fail",
      message: expect.stringContaining(
        `ticket ${TICKET} has no approved contract: run sdlc prework ${TICKET}`,
      ),
    });
  });

  it("approved ticket with matching hash, in-scope files and valid proofs passes", async () => {
    const f = makeApprovedFixture();
    const result = await evaluateContractGate(f.input, f.deps);
    expect(result.ok).toBe(true);
    expect(result.exitCode).toBe(0);
    expect(findCheck(result, "contract")).toMatchObject({
      status: "pass",
      message: expect.stringContaining(
        `contract ${f.parsed.hash.slice(0, 8)}, approved by James at ${f.approvedAt}`,
      ),
    });
    expect(findCheck(result, "proofs-required")?.status).toBe("pass");
    expect(findCheck(result, "scope")?.status).toBe("pass");
  });

  it("edited-after-approval fails closed when hash differs from approved grant", async () => {
    const f = makeApprovedFixture({ overrideHash: "f".repeat(64) });
    const result = await evaluateContractGate(f.input, f.deps);
    expect(result.ok).toBe(false);
    expect(result.exitCode).toBe(1);
    expect(findCheck(result, "contract")).toMatchObject({
      status: "fail",
      message: expect.stringContaining(
        `ticket ${TICKET} has no approved contract: run sdlc prework ${TICKET}`,
      ),
    });
  });

  it("malformed or oversized contract block fails closed", async () => {
    const f = makeApprovedFixture();
    f.deps.readLinear.mockResolvedValue("## Proof contract\n```json\n{bad\n```");
    const malformed = await evaluateContractGate(f.input, f.deps);
    expect(malformed.ok).toBe(false);
    expect(findCheck(malformed, "contract")?.status).toBe("fail");
    expect(findCheck(malformed, "contract")?.message).toContain(
      `run sdlc prework ${TICKET}`,
    );

    const oversizedSchema = {
      ...CONTRACT_SCHEMA,
      requirements: [
        {
          id: "REQ-CONTRACT-1",
          claim: "x".repeat(70 * 1024),
          check: ["node", "test.js"],
        },
      ],
    };
    f.deps.readLinear.mockResolvedValue(
      `## Proof contract\n\`\`\`json\n${JSON.stringify(oversizedSchema)}\n\`\`\``,
    );
    const oversized = await evaluateContractGate(f.input, f.deps);
    expect(oversized.ok).toBe(false);
    expect(findCheck(oversized, "contract")?.status).toBe("fail");
    expect(findCheck(oversized, "contract")?.message).toMatch(/oversized/);
  });

  it("Linear unreachable fails closed with contract unavailable", async () => {
    const f = makeApprovedFixture();
    f.deps.readLinear.mockRejectedValue(new Error("Linear API 503"));
    const result = await evaluateContractGate(f.input, f.deps);
    expect(result.ok).toBe(false);
    expect(result.exitCode).toBe(1);
    expect(findCheck(result, "contract")).toMatchObject({
      status: "fail",
      message: expect.stringContaining("contract unavailable"),
    });
  });

  it("rejects locked-path and whole-repo globs at contract parse / prework", () => {
    for (const badGlob of [".github/workflows/**", "rules/**", "**", "src/**"]) {
      const badDesc = `## Proof contract\n\`\`\`json\n${JSON.stringify({
        ...CONTRACT_SCHEMA,
        "allowed-files": [badGlob],
      })}\n\`\`\``;
      expect(() => parseContract(TICKET, badDesc)).toThrow();
    }
  });

  it("proof record with a different contract hash is rejected", async () => {
    const f = makeApprovedFixture({ proofHash: "d".repeat(64) });
    const result = await evaluateContractGate(f.input, f.deps);
    expect(result.ok).toBe(false);
    expect(result.exitCode).toBe(1);
    expect(findCheck(result, "proofs-required")?.status).toBe("fail");
    expect(findCheck(result, "proof:REQ-CONTRACT-1")).toMatchObject({
      status: "fail",
      message: expect.stringMatching(/contract hash mismatch/),
    });
  });

  it("out-of-scope file fails scope check", async () => {
    const f = makeApprovedFixture({
      files: [{ filename: "src/other.js", status: "modified" }],
    });
    const result = await evaluateContractGate(f.input, f.deps);
    expect(result.ok).toBe(false);
    expect(findCheck(result, "scope")).toMatchObject({
      status: "fail",
      message: expect.stringContaining("src/other.js"),
    });
  });

  it("docs-only exemption remains unchanged without calling Linear when real git modes are regular", async () => {
    const f = makeApprovedFixture({
      files: [
        { filename: "README.md", status: "modified" },
        { filename: "docs/guide.md", status: "added" },
      ],
    });
    const result = await evaluateContractGate(
      {
        ...f.input,
        diffEntries: [
          { status: "M", oldMode: "100644", newMode: "100644", paths: ["README.md"] },
          { status: "A", oldMode: "000000", newMode: "100644", paths: ["docs/guide.md"] },
        ],
      },
      f.deps,
    );
    expect(result.ok).toBe(true);
    expect(result.exitCode).toBe(0);
    expect(findCheck(result, "contract")).toMatchObject({
      status: "skip",
      message: expect.stringContaining("docs-only"),
    });
    expect(findCheck(result, "proofs-required")).toMatchObject({
      status: "skip",
      message: expect.stringContaining("docs-only"),
    });
    expect(findCheck(result, "scope")).toMatchObject({
      status: "skip",
      message: expect.stringContaining("docs-only"),
    });
    expect(f.deps.readLinear).not.toHaveBeenCalled();
  });
});
