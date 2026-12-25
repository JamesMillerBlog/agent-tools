import { describe, it, expect } from "vitest";
import { makeAuthenticator } from "./fixtures/soft-authenticator.js";

const schema = {
  v: 1,
  requirements: [
    {
      id: "REQ-CONTRACT-1",
      claim: "Current contract must be approved.",
      check: ["node", "test/check.mjs"],
    },
  ],
  "allowed-files": ["src/lib/proof-contract.js", "test/**"],
};
const block = (value) =>
  `## Proof contract\n\n\`\`\`json\n${JSON.stringify(value)}\n\`\`\`\n`;
const NOW = Date.parse("2026-12-21T21:00:00Z");
describe("Linear proof contract", () => {
  it("canonicalizes only one fixed block including ticket identity", async () => {
    const { parseContract } = await import("../src/lib/proof-contract.js");
    const first = parseContract("JAM-362", block(schema));
    const other = parseContract(
      "JAM-362",
      `Unrelated outside text\n${block({ "allowed-files": ["test/**", "src/lib/proof-contract.js"], requirements: [{ check: ["node", "test/check.mjs"], claim: " Current   contract must be approved. ", id: "REQ-CONTRACT-1" }], v: 1 })}\nChanged outside prose`,
    );
    expect(other.hash).toBe(first.hash);
    expect(parseContract("JAM-359", block(schema)).hash).not.toBe(first.hash);
    expect(first.canonical).toContain("JAM-362");
  });
  it.each([
    "**",
    "**/*",
    "./**",
    "src/**",
    "src/lib/**",
    "rules/**",
    ".github/**",
    ".sdlc/**",
    "image.lock",
    "bin/grant-*.mjs",
    "../test/**",
    "test/../rules/**",
    "*/**",
  ])("refuses unsafe scope %s", async (glob) => {
    const { parseContract } = await import("../src/lib/proof-contract.js");
    expect(() =>
      parseContract("JAM-362", block({ ...schema, "allowed-files": [glob] })),
    ).toThrow(/scope|glob|locked|path/);
  });
  it("rejects ambiguous, oversized, malformed and placeholder contracts", async () => {
    const { parseContract } = await import("../src/lib/proof-contract.js");
    for (const text of [
      block(schema).repeat(2),
      block(schema).replace('"v":1', '"v":1,"v":1'),
      "## Proof contract\n```json\n{bad\n```",
      block({ ...schema, extra: true }),
      block({
        ...schema,
        requirements: [{ ...schema.requirements[0], claim: "TODO" }],
      }),
      block({
        ...schema,
        requirements: [{ ...schema.requirements[0], claim: "x".repeat(70000) }],
      }),
    ])
      expect(() => parseContract("JAM-362", text)).toThrow();
  });
  it("uses case-sensitive globs, checking both rename paths", async () => {
    const { parseContract, scopeContract } = await import(
      "../src/lib/proof-contract.js"
    );
    const contract = parseContract("JAM-362", block(schema)).contract;
    expect(
      scopeContract(contract, [{ filename: "test/a.js", status: "modified" }])
        .status,
    ).toBe("pass");
    expect(
      scopeContract(contract, [
        {
          filename: "test/a.js",
          previous_filename: "rules/a",
          status: "renamed",
        },
      ]).status,
    ).toBe("fail");
    expect(
      scopeContract(contract, [{ filename: "TEST/a.js", status: "modified" }])
        .status,
    ).toBe("fail");
  });
});
describe("passkey contract grant", () => {
  it("signature covers kind, repo, ticket, full contract hash, approval time and expiry", async () => {
    const { contractChallenge, encodeContractGrant, verifyContractGrant } =
      await import("../src/lib/contract-grant.js");
    const auth = makeAuthenticator();
    const identity = {
      kind: "contract",
      repo: "JamesMillerBlog/agent-tools",
      ticket: "JAM-362",
      hash: "a".repeat(64),
      approvedAt: new Date(NOW).toISOString(),
      exp: new Date(NOW + 3600000).toISOString(),
    };
    const assertion = auth.assert({
      entries: [],
      exp: identity.exp,
      challenge: contractChallenge(identity),
    });
    const grant = { ...assertion, ...identity };
    delete grant.entries;
    const line = encodeContractGrant(grant);
    expect(
      verifyContractGrant(line, auth.credential, identity, NOW).valid,
    ).toBe(true);
    for (const change of [
      { ticket: "JAM-359" },
      { hash: "a".repeat(63) + "b" },
      { repo: "JamesMillerBlog/blog" },
      { approvedAt: new Date(NOW - 1000).toISOString() },
      { kind: "head" },
    ])
      expect(
        verifyContractGrant(
          encodeContractGrant({ ...grant, ...change }),
          auth.credential,
          { ...identity, ...change },
          NOW,
        ).valid,
      ).toBe(false);
    expect(
      verifyContractGrant(line, auth.credential, identity, NOW + 3600001).valid,
    ).toBe(true);
    expect(
      verifyContractGrant(line, auth.credential, identity, NOW + 3600001, {
        enforceExpiry: true,
      }).valid,
    ).toBe(false);
  });
});
