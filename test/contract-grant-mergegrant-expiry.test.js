import { describe, expect, it } from "vitest";
import { makeAuthenticator } from "./fixtures/soft-authenticator.js";
import {
  contractBatchChallenge,
  contractChallenge,
  encodeContractGrant,
  materializeBatchEntryGrant,
  verifyContractGrant,
} from "../src/lib/contract-grant.js";
import { parseContract } from "../src/lib/proof-contract.js";

const REPO = "JamesMillerBlog/agent-tools";
const TICKET = "JAM-389";
const APPROVED_MS = Date.parse("2026-12-21T10:00:00.000Z");
const APPROVED_AT = new Date(APPROVED_MS).toISOString();
const EXP_AT = new Date(APPROVED_MS + 23 * 3600 * 1000).toISOString();
const BEFORE_EXP = APPROVED_MS + 60_000;
const AT_EXP = Date.parse(EXP_AT);
const AFTER_EXP = APPROVED_MS + 48 * 3600 * 1000;

const DESCRIPTION = `## Proof contract

\`\`\`json
${JSON.stringify({
  v: 1,
  requirements: [
    {
      id: "REQ-MG-1",
      claim: "Merge grants enforce expiry when requireMergeGrant is set.",
      check: ["node", "-e", "0"],
    },
  ],
  "allowed-files": ["src/lib/contract-grant.js", "test/**"],
})}
\`\`\`
`;

function signSingleGrant(auth, { mergeGrant = false } = {}) {
  const parsed = parseContract(TICKET, DESCRIPTION);
  const identity = {
    kind: "contract",
    repo: REPO,
    ticket: TICKET,
    hash: parsed.hash,
    approvedAt: APPROVED_AT,
    exp: EXP_AT,
    ...(mergeGrant ? { mergeGrant: true } : {}),
  };
  const assertion = auth.assert({
    entries: [],
    exp: identity.exp,
    challenge: contractChallenge(identity),
  });
  delete assertion.entries;
  return {
    identity,
    line: encodeContractGrant({ ...assertion, ...identity }),
  };
}

function signBatchMergeGrant(auth) {
  const parsed = parseContract(TICKET, DESCRIPTION);
  const entry = { repo: REPO, ticket: TICKET, hash: parsed.hash };
  const batchBase = {
    kind: "contract-batch",
    scope: { kind: "tickets", label: "merge-grant-expiry-test" },
    permissions: {
      approvePlans: true,
      plannerAmendments: false,
      mergeWhenReady: true,
    },
    entries: [entry],
    approvedAt: APPROVED_AT,
    exp: EXP_AT,
  };
  const assertion = auth.assert({
    entries: [],
    exp: batchBase.exp,
    challenge: contractBatchChallenge(batchBase),
  });
  delete assertion.entries;
  const batch = { ...assertion, ...batchBase };
  return {
    entry,
    ...materializeBatchEntryGrant(batch, entry),
  };
}

describe("verifyContractGrant requireMergeGrant expiry enforcement", () => {
  it("refuses expired single mergeGrant:true with requireMergeGrant and accepts before exp", () => {
    const auth = makeAuthenticator();
    const { identity, line } = signSingleGrant(auth, { mergeGrant: true });

    expect(
      verifyContractGrant(
        line,
        auth.credential,
        { repo: REPO, ticket: TICKET, hash: identity.hash, requireMergeGrant: true },
        BEFORE_EXP,
      ).valid,
    ).toBe(true);

    expect(
      verifyContractGrant(
        line,
        auth.credential,
        { repo: REPO, ticket: TICKET, hash: identity.hash, requireMergeGrant: true },
        AT_EXP,
      ).valid,
    ).toBe(false);

    expect(
      verifyContractGrant(
        line,
        auth.credential,
        { repo: REPO, ticket: TICKET, hash: identity.hash, requireMergeGrant: true },
        AFTER_EXP,
      ).valid,
    ).toBe(false);

    expect(
      verifyContractGrant(
        line,
        auth.credential,
        { repo: REPO, ticket: TICKET, hash: identity.hash, requireMergeGrant: true },
        AFTER_EXP,
        { enforceExpiry: false },
      ).valid,
    ).toBe(false);
  });

  it("refuses expired batch mergeGrant:true with requireMergeGrant and accepts before exp", () => {
    const auth = makeAuthenticator();
    const { entry, line } = signBatchMergeGrant(auth);

    expect(
      verifyContractGrant(
        line,
        auth.credential,
        { repo: REPO, ticket: TICKET, hash: entry.hash, requireMergeGrant: true },
        BEFORE_EXP,
      ).valid,
    ).toBe(true);

    expect(
      verifyContractGrant(
        line,
        auth.credential,
        { repo: REPO, ticket: TICKET, hash: entry.hash, requireMergeGrant: true },
        AT_EXP,
      ).valid,
    ).toBe(false);

    expect(
      verifyContractGrant(
        line,
        auth.credential,
        { repo: REPO, ticket: TICKET, hash: entry.hash, requireMergeGrant: true },
        AFTER_EXP,
      ).valid,
    ).toBe(false);

    expect(
      verifyContractGrant(
        line,
        auth.credential,
        { repo: REPO, ticket: TICKET, hash: entry.hash, requireMergeGrant: true },
        AFTER_EXP,
        { enforceExpiry: false },
      ).valid,
    ).toBe(false);
  });

  it("still verifies an expired plain approval without requireMergeGrant", () => {
    const auth = makeAuthenticator();
    const { identity, line } = signSingleGrant(auth, { mergeGrant: false });

    const verdict = verifyContractGrant(
      line,
      auth.credential,
      { repo: REPO, ticket: TICKET, hash: identity.hash },
      AFTER_EXP,
    );
    expect(verdict.valid).toBe(true);
    expect(verdict.grant.hash).toBe(identity.hash);
  });
});
