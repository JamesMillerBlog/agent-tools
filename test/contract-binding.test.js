// @ts-check
// Real integration tests for src/lib/contract-binding.js — the ONE shared
// contract-binding module used by both PR 98 (contract gate) and PR 108 (replay).
// Zero mocks of the contract layer: only network edges (fetcher) are injected.
import { describe, expect, it, vi } from "vitest";
import { makeAuthenticator } from "./fixtures/soft-authenticator.js";
import { parseContract } from "../src/lib/proof-contract.js";
import {
  contractChallenge,
  encodeContractGrant,
} from "../src/lib/contract-grant.js";
import {
  bindRecordsToContract,
  loadApprovedContract,
  resolveTrustedTicket,
  verifyTrustedBase,
} from "../src/lib/contract-binding.js";

const REPO = "JamesMillerBlog/agent-tools";
const TICKET = "JAM-359";
const TRUSTED_SHA = "b".repeat(40);
const HEAD_SHA = "a".repeat(40);
const NOW = Date.parse("2026-12-21T12:00:00.000Z");
const APPROVED_AT = new Date(NOW - 60_000).toISOString();
const EXP = new Date(NOW + 3_600_000).toISOString();

const SCHEMA = {
  v: 1,
  requirements: [
    {
      id: "REQ-BIND-1",
      claim: "Only exact argv matches.",
      check: ["npx", "vitest", "run", "test/contract-binding.test.js"],
    },
  ],
  "allowed-files": ["src/lib/contract-binding.js", "test/**"],
};
const DESCRIPTION = `## Proof contract\n\`\`\`json\n${JSON.stringify(SCHEMA)}\n\`\`\``;

function makeGrantFixture() {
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
  const line = encodeContractGrant({ ...assertion, ...identity });
  return { auth, parsed, line };
}

function makeNetworkFetcher({
  description = DESCRIPTION,
  archivedAt = null,
  trashed = false,
  comments = /** @type {any[]} */ ([]),
  credential = /** @type {any} */ ({}),
} = {}) {
  /** @type {Array<{url:string, auth:string|null}>} */
  const calls = [];
  const jsonRes = (body) =>
    new Response(JSON.stringify(body), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  const fetcher = vi.fn(async (url, init = {}) => {
    const headers = new Headers(init.headers);
    calls.push({ url: String(url), auth: headers.get("Authorization") });
    const u = String(url);
    if (u === "https://api.linear.app/graphql") {
      return jsonRes({
        data: {
          issue: { identifier: TICKET, description, archivedAt, trashed },
        },
      });
    }
    if (u.includes("/contents/rules/contract-grants.json")) {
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
        content: Buffer.from(JSON.stringify(credential)).toString("base64"),
      });
    }
    if (u.includes("/contents/.sdlc/protected-paths")) {
      return jsonRes({
        type: "file",
        encoding: "base64",
        content: Buffer.from(".github/workflows/**\nrules/**\n").toString(
          "base64",
        ),
      });
    }
    if (u.endsWith("/issues/77")) {
      return jsonRes({ number: 77 });
    }
    if (u.includes("/issues/77/comments")) {
      return jsonRes(comments);
    }
    throw new Error(`unexpected fetch URL: ${u}`);
  });
  return { fetcher, calls };
}

describe("contract-binding (single shared module for PR 98 and PR 108)", () => {
  it("resolveTrustedTicket binds exactly one body Ticket line to sdlc/<TICKET>/ branch", () => {
    expect(
      resolveTrustedTicket(
        {
          body: "Ticket: [JAM-359](https://linear.app/issue/JAM-359)",
          head: { ref: "sdlc/JAM-359/binding" },
        },
        { headCommitMessage: "feat(proofs): bind\n\nTicket: JAM-359\n" },
      ),
    ).toEqual({ ok: true, ticket: "JAM-359" });

    expect(
      resolveTrustedTicket({
        title: "JAM-359 in title only",
        body: "no ticket line",
        head: { ref: "sdlc/JAM-359/binding" },
      }).ok,
    ).toBe(false);

    expect(
      resolveTrustedTicket({
        body: "Ticket: [JAM-359](x)\nTicket: [JAM-362](y)",
        head: { ref: "sdlc/JAM-359/binding" },
      }).ok,
    ).toBe(false);

    expect(
      resolveTrustedTicket({
        body: "Ticket: [JAM-359](x)",
        head: { ref: "sdlc/JAM-999/other" },
      }).ok,
    ).toBe(false);

    expect(
      resolveTrustedTicket({
        body: "Ticket: [JAM-359](x)",
        head: { ref: "feature/no-prefix" },
      }).ok,
    ).toBe(false);
  });

  it("verifyTrustedBase requires default branch and 40-hex commit SHA", () => {
    expect(
      verifyTrustedBase({
        baseRef: "main",
        defaultBranch: "main",
        baseSha: TRUSTED_SHA,
      }),
    ).toEqual({ ok: true, baseRef: "main", baseSha: TRUSTED_SHA });
    expect(
      verifyTrustedBase({
        baseRef: "dev",
        defaultBranch: "main",
        baseSha: TRUSTED_SHA,
      }).ok,
    ).toBe(false);
    expect(
      verifyTrustedBase({
        baseRef: "main",
        defaultBranch: "main",
        baseSha: "main",
      }).ok,
    ).toBe(false);
  });

  it("loadApprovedContract passes string Linear key, Bearer GitHub token, and returns real array requirements (catches PR 108 pass-4 MUST-1)", async () => {
    const { auth, parsed, line } = makeGrantFixture();
    const { fetcher, calls } = makeNetworkFetcher({
      comments: [{ body: line }],
      credential: auth.credential,
    });
    const loaded = await loadApprovedContract(
      {
        repo: REPO,
        ticket: TICKET,
        trustedSha: TRUSTED_SHA,
        baseRef: "main",
        defaultBranch: "main",
        linearKey: "lin_test_key",
        githubToken: "gh_test_tok",
        now: NOW,
      },
      { fetcher: /** @type {any} */ (fetcher) },
    );

    const linearCall = calls.find((c) => c.url.includes("api.linear.app"));
    expect(linearCall?.auth).toBe("lin_test_key");
    const ghCall = calls.find((c) => c.url.includes("api.github.com"));
    expect(ghCall?.auth).toBe("Bearer gh_test_tok");
    expect(loaded.hash).toBe(parsed.hash);
    expect(loaded.approvedAt).toBe(APPROVED_AT);
    expect(Array.isArray(loaded.requirements)).toBe(true);
    expect(loaded.requirements[0]).toEqual({
      id: "REQ-BIND-1",
      claim: "Only exact argv matches.",
      check: ["npx", "vitest", "run", "test/contract-binding.test.js"],
    });
  });

  it("loadApprovedContract fails closed on non-default baseRef and archived Linear ticket", async () => {
    const { auth, line } = makeGrantFixture();
    const { fetcher, calls } = makeNetworkFetcher({
      comments: [{ body: line }],
      credential: auth.credential,
    });
    await expect(
      loadApprovedContract(
        {
          repo: REPO,
          ticket: TICKET,
          trustedSha: TRUSTED_SHA,
          baseRef: "attacker-branch",
          defaultBranch: "main",
          linearKey: "lin_test_key",
          githubToken: "gh_test_tok",
          now: NOW,
        },
        { fetcher: /** @type {any} */ (fetcher) },
      ),
    ).rejects.toThrow(/not default branch/);
    expect(calls).toHaveLength(0);

    const archived = makeNetworkFetcher({
      comments: [{ body: line }],
      credential: auth.credential,
      archivedAt: "2026-12-20T00:00:00.000Z",
    });
    await expect(
      loadApprovedContract(
        {
          repo: REPO,
          ticket: TICKET,
          trustedSha: TRUSTED_SHA,
          linearKey: "lin_test_key",
          githubToken: "gh_test_tok",
          now: NOW,
        },
        { fetcher: /** @type {any} */ (archived.fetcher) },
      ),
    ).rejects.toThrow(/contract unavailable/);
  });

  it("bindRecordsToContract enforces 1:1 records, exact argv/ticket/hash/approvedAt, and rejects PR 108 object shape mismatch", async () => {
    const { auth, line } = makeGrantFixture();
    const { fetcher } = makeNetworkFetcher({
      comments: [{ body: line }],
      credential: auth.credential,
    });
    const loaded = await loadApprovedContract(
      {
        repo: REPO,
        ticket: TICKET,
        trustedSha: TRUSTED_SHA,
        linearKey: "lin_test_key",
        githubToken: "gh_test_tok",
        now: NOW,
      },
      { fetcher: /** @type {any} */ (fetcher) },
    );

    const validRecord = {
      repo: REPO,
      head: HEAD_SHA,
      requirement: { id: "REQ-BIND-1", text: "Only exact argv matches." },
      command: {
        argv: ["npx", "vitest", "run", "test/contract-binding.test.js"],
        cwd: ".",
      },
      contract: { ticket: TICKET, hash: loaded.hash, approvedAt: APPROVED_AT },
      result: { status: "PASS", exitCode: 0 },
    };

    const ok = await bindRecordsToContract(loaded, [validRecord], {
      headSha: HEAD_SHA,
      verifyRecord: async () => ({ ok: true, message: "ok" }),
    });
    expect(ok.ok).toBe(true);
    expect(ok.verified).toHaveLength(1);

    // PR 108 pass-4 MUST-1 guard: keyed object instead of array MUST throw.
    await expect(
      bindRecordsToContract(
        /** @type {any} */ ({
          ...loaded,
          requirements: { "REQ-BIND-1": "Only exact argv matches." },
        }),
        [validRecord],
      ),
    ).rejects.toThrow(/non-empty array/);

    // Extra record not declared in contract -> FAIL.
    const extra = await bindRecordsToContract(loaded, [
      validRecord,
      { ...validRecord, requirement: { id: "REQ-EXTRA-9", text: "extra" } },
    ]);
    expect(extra.ok).toBe(false);
    expect(
      extra.checks.find((c) => c.name === "proof:REQ-EXTRA-9")?.status,
    ).toBe("fail");

    // Duplicate record for same req -> FAIL.
    const dup = await bindRecordsToContract(loaded, [validRecord, validRecord]);
    expect(dup.ok).toBe(false);
    expect(dup.checks.find((c) => c.name === "proof:REQ-BIND-1")?.message).toMatch(
      /duplicate/,
    );

    // Wrong command argv -> FAIL.
    const badCmd = await bindRecordsToContract(loaded, [
      { ...validRecord, command: { argv: ["true"], cwd: "." } },
    ]);
    expect(badCmd.ok).toBe(false);
    expect(badCmd.checks.find((c) => c.name === "proof:REQ-BIND-1")?.message).toMatch(
      /argv/,
    );
  });
});
