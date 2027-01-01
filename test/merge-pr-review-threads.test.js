// @ts-check
import { describe, expect, it } from "vitest";
import { main } from "../bin/merge-pr.mjs";
import { encodeGrant } from "../src/lib/grant.js";
import { makeAuthenticator } from "./fixtures/soft-authenticator.js";

const REPO = "JamesMillerBlog/agent-tools";
const H1 = "a".repeat(40);
const BODY =
  "## Summary\nAdds review-thread gate.\n\n## Verification\nTests pass, exit 0.\n\n## Risks\nNo bypass path exists.\n";
const NOW = Date.parse("2026-12-20T12:00:00Z");
const auth = makeAuthenticator({
  rpId: "grants.example",
  origin: "https://grants.example",
  credentialId: "cred-1",
});
const grantLine = (sha = H1, pr = 7) =>
  encodeGrant(
    auth.assert({
      entries: [{ repo: REPO, pr, sha }],
      exp: "2026-12-20T14:00:00Z",
    }),
  );

const check = (name, conclusion = "SUCCESS") => ({
  __typename: "CheckRun",
  name,
  status: "COMPLETED",
  conclusion,
  completedAt: "2026-12-20T11:55:00Z",
  isRequired: true,
  checkSuite: { app: { databaseId: 15368 } },
});

const gql = ({
  number = 7,
  state = "CLEAN",
  head = H1,
  prState = "OPEN",
  reviewThreads = { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
} = {}) => ({
  data: {
    repository: {
      pullRequest: {
        number,
        state: prState,
        isDraft: false,
        body: BODY,
        mergeable: "MERGEABLE",
        mergeStateStatus: state,
        headRefOid: head,
        baseRefName: "main",
        baseRefOid: "c".repeat(40),
        mergeCommit: prState === "MERGED" ? { oid: "d".repeat(40) } : null,
        commits: {
          nodes: [
            {
              commit: {
                oid: head,
                statusCheckRollup: {
                  contexts: { nodes: [check("test"), check("sdlc / grant-valid")] },
                },
              },
            },
          ],
        },
        ...(reviewThreads === null ? {} : { reviewThreads }),
      },
    },
  },
});

const run = (id) => ({
  id,
  status: "completed",
  conclusion: "success",
  completed_at: "2026-12-20T11:55:00Z",
});

function fakeGh({ prs, extraPages = [], comments = [{ id: 1, body: `<!-- ${grantLine()} -->` }] }) {
  const calls = [];
  let gi = 0;
  let pi = 0;
  const gh = async (args) => {
    calls.push(args);
    const j = args.join(" ");
    const ok = (o) => ({
      code: 0,
      stdout: typeof o === "string" ? o : JSON.stringify(o),
      stderr: "",
    });
    if (args[0] === "api" && args[1] === "graphql") {
      if (j.includes("cursor-")) {
        return ok(extraPages[Math.min(pi++, extraPages.length - 1)]);
      }
      return ok(prs[Math.min(gi++, prs.length - 1)]);
    }
    if (j.includes("/check-runs?")) return ok({ check_runs: [run(1)] });
    if (j.includes("grant-credential.json")) return ok(auth.credential);
    if (j.includes(".sdlc/protected-paths")) return ok(".github/workflows/**\n.sdlc/**\nbin/merge-pr.mjs\n");
    if (j.includes("/pulls/") && j.includes("/files")) return ok([]);
    if (j.includes("/compare/")) return ok({ status: "ahead", behind_by: 0 });
    if (j.includes("/issues/") && j.includes("/comments")) return ok(comments);
    if (j.includes("/rules/branches/main"))
      return ok([
        {
          type: "required_status_checks",
          parameters: {
            required_status_checks: [{ context: "test" }, { context: "sdlc / grant-valid" }],
          },
        },
      ]);
    if (j.includes("/commits?sha=main")) return ok([]);
    if (j.includes("rule-suites")) return ok([]);
    if (args[0] === "pr" && args[1] === "merge") return ok("");
    return { code: 1, stdout: "", stderr: `unmocked: ${j}` };
  };
  return { gh, calls };
}

async function go(f) {
  const out = [];
  const err = [];
  const code = await main([REPO, "7"], {
    gh: f.gh,
    out: (s) => out.push(s),
    err: (s) => err.push(s),
    now: () => NOW,
    sleep: async () => {},
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

const merged = (f) => f.calls.filter((c) => c[0] === "pr" && c[1] === "merge");

describe("REQ-MRT-1: merge-pr refuses to merge with unresolved review threads", () => {
  it("REQ-MRT-1 blocks when any reviewThread is unresolved, allows when all are resolved, and fails closed if missing or truncated", async () => {
    const unresolved = fakeGh({
      prs: [
        gql({
          reviewThreads: {
            pageInfo: { hasNextPage: false, endCursor: null },
            nodes: [{ isResolved: true }, { isResolved: false }],
          },
        }),
      ],
    });
    const rUnresolved = await go(unresolved);
    expect(rUnresolved.code).toBe(1);
    expect(rUnresolved.err).toMatch(/unresolved|review thread/i);
    expect(merged(unresolved)).toHaveLength(0);

    const allResolved = fakeGh({
      prs: [
        gql({
          reviewThreads: {
            pageInfo: { hasNextPage: false, endCursor: null },
            nodes: [{ isResolved: true }, { isResolved: true }],
          },
        }),
        gql({ prState: "MERGED" }),
      ],
    });
    const rResolved = await go(allResolved);
    expect(rResolved.code).toBe(0);
    expect(merged(allResolved)).toHaveLength(1);

    const missing = fakeGh({
      prs: [gql({ reviewThreads: null })],
    });
    const rMissing = await go(missing);
    expect(rMissing.code).toBe(1);
    expect(rMissing.err).toMatch(/review thread/i);
    expect(merged(missing)).toHaveLength(0);

    const graphqlCalls = unresolved.calls.filter((c) => c[0] === "api" && c[1] === "graphql");
    expect(graphqlCalls.some((c) => c.join(" ").includes("reviewThreads"))).toBe(true);
    expect(graphqlCalls.some((c) => c.join(" ").includes("isResolved"))).toBe(true);
  });
});

describe("REQ-MRT-2: merge-pr fails closed on paginated unresolved review threads", () => {
  it("REQ-MRT-2 follows reviewThreads pagination and blocks if a later page has an unresolved thread", async () => {
    const pagedUnresolved = fakeGh({
      prs: [
        gql({
          reviewThreads: {
            pageInfo: { hasNextPage: true, endCursor: "cursor-1" },
            nodes: [{ isResolved: true }],
          },
        }),
      ],
      extraPages: [
        {
          data: {
            repository: {
              pullRequest: {
                reviewThreads: {
                  pageInfo: { hasNextPage: false, endCursor: null },
                  nodes: [{ isResolved: false }],
                },
              },
            },
          },
        },
      ],
    });
    const rPaged = await go(pagedUnresolved);
    expect(rPaged.code).toBe(1);
    expect(rPaged.err).toMatch(/unresolved|review thread/i);
    expect(merged(pagedUnresolved)).toHaveLength(0);
  });
});
