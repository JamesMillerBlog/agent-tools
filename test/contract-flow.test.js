import { describe, expect, it, vi } from "vitest";
import { makeAuthenticator } from "./fixtures/soft-authenticator.js";
import { parseContract } from "../src/lib/proof-contract.js";
import {
  contractChallenge,
  encodeContractGrant,
} from "../src/lib/contract-grant.js";
import { requireApprovedContract } from "../src/lib/contract-authority.js";
const schema = {
  v: 1,
  requirements: [
    {
      id: "REQ-CONTRACT-1",
      claim: "Only approved work starts.",
      check: ["node", "test/check.mjs"],
    },
  ],
  "allowed-files": ["test/**"],
};
const description = `## Proof contract\n\n\`\`\`json\n${JSON.stringify(schema)}\n\`\`\``;
const repo = "JamesMillerBlog/agent-tools",
  ticket = "JAM-362",
  now = Date.now();
function fixture() {
  const auth = makeAuthenticator(),
    { hash } = parseContract(ticket, description);
  const identity = {
    kind: "contract",
    repo,
    ticket,
    hash,
    approvedAt: new Date(now).toISOString(),
    exp: new Date(now + 3600000).toISOString(),
  };
  const assertion = auth.assert({
    entries: [],
    exp: identity.exp,
    challenge: contractChallenge(identity),
  });
  delete assertion.entries;
  const line = encodeContractGrant({ ...assertion, ...identity });
  return {
    line,
    hash,
    identity,
    authority: vi.fn(async () => ({
      comments: [{ body: line, user: { login: "untrusted-transport" } }],
      credential: auth.credential,
    })),
    readLinear: vi.fn(async () => description),
    now: () => now,
  };
}
describe("prework and start approval", () => {
  it("prework file/stdin export produces a hash and a bound, plain-words page request without Linear credentials", async () => {
    const { run } = await import("../src/commands/prework.js");
    const open = vi.fn(async () => {});
    const result = await run(
      [ticket, "--repo", repo, "--file", "-"],
      { env: {}, cwd: ".", stdout() {} },
      {
        readInput: async () => description,
        open,
        authority: async () => ({ locked: undefined }),
      },
    );
    expect(result.exitCode).toBe(0);
    expect(result.data.hash).toBe(parseContract(ticket, description).hash);
    expect(result.data.summary).toContain("Only approved work starts.");
    expect(result.data.summary).toContain("test/**");
    const emittedUrl = open.mock.calls[0][0];
    expect(result.data.approvalUrl).toBe(emittedUrl);
    expect(
      emittedUrl.startsWith("https://grant.jamesmiller.blog/?kind=contract#"),
    ).toBe(true);
    const url = new URL(emittedUrl);
    expect(url.origin).toBe("https://grant.jamesmiller.blog");
    expect(url.pathname).toBe("/");
    expect(url.search).toBe("?kind=contract");
    expect(url.searchParams.get("kind")).toBe("contract");
    const payload = JSON.parse(
      Buffer.from(url.hash.slice(1), "base64url").toString("utf8"),
    );
    expect(payload.hash).toBe(result.data.hash);
    expect(payload.ticket).toBe(ticket);
    expect(url.search).not.toContain("Only");
  });
  it("live start accepts signed current hash from arbitrary comment author", async () => {
    const deps = fixture();
    expect((await requireApprovedContract({ repo, ticket }, deps)).hash).toBe(
      deps.hash,
    );
    expect(deps.readLinear).toHaveBeenCalledExactlyOnceWith(ticket);
  });
  it("changed Linear block, unreachable Linear or unsigned ledger cannot start", async () => {
    for (const change of ["edited", "unreachable", "unsigned"]) {
      const deps = fixture();
      if (change === "edited")
        deps.readLinear.mockResolvedValue(
          description.replace("approved work", "changed work"),
        );
      if (change === "unreachable")
        deps.readLinear.mockRejectedValue(new Error("offline"));
      if (change === "unsigned")
        deps.authority.mockResolvedValue({
          comments: [{ body: "approved by James" }],
          credential: {},
        });
      await expect(
        requireApprovedContract({ repo, ticket }, deps),
      ).rejects.toThrow(
        `ticket ${ticket} has no approved contract: run sdlc prework ${ticket}`,
      );
    }
  });
  it("worker refuses before provisioning when current contract has no approval", async () => {
    const { run } = await import("../src/commands/worker.js");
    const recipe = vi.fn();
    const result = await run(
      [
        "start",
        "--repo",
        repo,
        "--ticket",
        ticket,
        "--task-file",
        "unused.txt",
      ],
      { env: {} },
      {
        recipe,
        approveContract: async () => {
          throw new Error(
            `ticket ${ticket} has no approved contract: run sdlc prework ${ticket}`,
          );
        },
      },
    );
    expect(result.exitCode).toBe(1);
    expect(result.errors.join(" ")).toContain(`run sdlc prework ${ticket}`);
    expect(recipe).not.toHaveBeenCalled();
  });
  it("artifacts repeat signed contract identity on index and every requirement", async () => {
    const { renderArtifacts, renderSummaryReport } = await import(
      "../src/lib/proof-summary.js"
    );
    const { identity } = fixture();
    const record = {
      requirement: { id: "REQ-CONTRACT-1", text: "Only approved work starts." },
      claim: "Approved work",
      command: { argv: ["node", "check.mjs"] },
      result: { status: "PASS", assertions: [], stdout: "" },
      contract: {
        ticket,
        hash: identity.hash,
        approvedAt: identity.approvedAt,
      },
    };
    const label = `contract ${identity.hash.slice(0, 8)}, approved by James at ${identity.approvedAt}`;
    expect(
      renderArtifacts(["REQ-CONTRACT-1"], [record]).split(label),
    ).toHaveLength(3);
    expect(
      renderSummaryReport(["REQ-CONTRACT-1"], [record]).split(label),
    ).toHaveLength(3);
  });
});
export { description };
