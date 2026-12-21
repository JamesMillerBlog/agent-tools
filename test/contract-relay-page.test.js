import { describe, expect, it, vi } from "vitest";
import { makeAuthenticator } from "./fixtures/soft-authenticator.js";
import { parseContract } from "../src/lib/proof-contract.js";
import {
  contractChallenge,
  encodeContractGrant,
  verifyContractGrant,
} from "../src/lib/contract-grant.js";
const now = Date.now(),
  repo = "JamesMillerBlog/agent-tools",
  ticket = "JAM-362";
const description =
  "## Proof contract\n```json\n" +
  JSON.stringify({
    v: 1,
    requirements: [
      {
        id: "REQ-CONTRACT-1",
        claim: "Scope is checked.",
        check: ["node", "check.mjs"],
      },
    ],
    "allowed-files": ["test/**"],
  }) +
  "\n```";
function fixture() {
  const auth = makeAuthenticator(),
    parsed = parseContract(ticket, description);
  const request = {
    ...parsed,
    ticket,
    repo,
    exp: new Date(now + 3600000).toISOString(),
  };
  const identity = {
    kind: "contract",
    repo,
    ticket,
    hash: parsed.hash,
    approvedAt: new Date(now).toISOString(),
    exp: request.exp,
  };
  const assertion = auth.assert({
    entries: [],
    exp: identity.exp,
    challenge: contractChallenge(identity),
  });
  delete assertion.entries;
  return {
    auth,
    request,
    identity,
    line: encodeContractGrant({ ...assertion, ...identity }),
  };
}
describe("contract relay and existing passkey page", () => {
  it("page recomputes displayed contract hash and uses the same registered credential", async () => {
    const { parseContractRequest, signContractRequest } = await import(
      "../grant-page-src/contract.js"
    );
    const f = fixture();
    const cfg = { ...f.auth.credential, allowedRepos: [repo] };
    const fragment =
      "#" + Buffer.from(JSON.stringify(f.request)).toString("base64url");
    const request = await parseContractRequest(fragment, cfg, now);
    const credentials = {
      get: vi.fn(async ({ publicKey }) => {
        const assertion = f.auth.assert({
          entries: [],
          exp: request.exp,
          challenge: Buffer.from(publicKey.challenge).toString("base64url"),
        });
        return {
          rawId: new TextEncoder().encode(f.auth.credential.credentialId),
          response: Object.fromEntries(
            ["authenticatorData", "clientDataJSON", "signature"].map((key) => [
              key,
              Buffer.from(assertion[key], "base64url"),
            ]),
          ),
        };
      }),
    };
    // Credential IDs are base64url bytes in WebAuthn; use matching synthetic ID.
    cfg.credentialId = Buffer.from(f.auth.credential.credentialId).toString(
      "base64url",
    );
    const line = await signContractRequest(request, {
      credentials,
      config: cfg,
      now: () => now,
    });
    expect(
      verifyContractGrant(
        line,
        { ...f.auth.credential, credentialId: cfg.credentialId },
        request,
        now,
      ).valid,
    ).toBe(true);
    const changed = { ...f.request, hash: "f".repeat(64) };
    await expect(
      parseContractRequest(
        "#" + Buffer.from(JSON.stringify(changed)).toString("base64url"),
        cfg,
        now,
      ),
    ).rejects.toThrow(/hash/);
  });
  it("relay posts only signature-valid contract approvals to the trusted designated issue, idempotently", async () => {
    const { relayContractGrant } = await import("../relay/contract-grants.js");
    const f = fixture(),
      post = vi.fn(async () => ({ id: 123 }));
    const store = {
      resolve: vi.fn(async () => ({ issue: 77, comments: [] })),
      post,
    };
    const result = await relayContractGrant(
      f.line,
      f.auth.credential,
      store,
      now,
    );
    expect(result.status).toBe("posted");
    expect(post).toHaveBeenCalledWith(
      repo,
      77,
      expect.stringContaining(f.line),
    );
    store.resolve.mockResolvedValue({
      issue: 77,
      comments: [{ body: f.line }],
    });
    expect(
      (await relayContractGrant(f.line, f.auth.credential, store, now)).status,
    ).toBe("skipped");
    expect(post).toHaveBeenCalledTimes(1);
    const invalid = f.line.slice(0, -4) + "bad";
    expect(
      (await relayContractGrant(invalid, f.auth.credential, store, now)).status,
    ).toBe("refused");
    expect(post).toHaveBeenCalledTimes(1);
  });
});
