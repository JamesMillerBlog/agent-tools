// JAM-382: prework and start-agent contract checks use SDLC_GH_TOKEN (read-only GitHub auth).
// Failing-first: REQ-PAUTH-1..3 are red on main (no token plumbing, no honest rate-limit text);
// REQ-PAUTH-4 pins today's token-less behaviour so it stays green before and after.
// No network: the GitHub metadata API is faked by stubbing global fetch.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { describe, expect, it, vi, afterEach } from "vitest";
import { parseContract } from "../src/lib/proof-contract.js";
import {
  contractChallenge,
  encodeContractGrant,
} from "../src/lib/contract-grant.js";
import {
  boundedJSON,
  ContractMetadataError,
  githubContractAPI,
  readLinearViaOrca,
  requireApprovedContract,
} from "../src/lib/contract-authority.js";
import { launcherEnv } from "../bin/lib/start-agent.mjs";
import { makeAuthenticator } from "./fixtures/soft-authenticator.js";

const REPO = "JamesMillerBlog/agent-tools";
const TICKET = "JAM-382";
const TOKEN = "sdlc-fake-bearer-token-value-0001";
const MALFORMED = "bad token\nwith spaces\tand\x07control";
const BASE = "a".repeat(40);
const LEDGER = 115;
const SCHEMA = {
  v: 1,
  requirements: [
    {
      id: "REQ-PAUTH-1",
      claim: "prework sends Authorization Bearer when SDLC_GH_TOKEN is set.",
      check: ["node", "-e", "0"],
    },
    {
      id: "REQ-PAUTH-2",
      claim: "start-agent contract check sends Authorization Bearer.",
      check: ["node", "-e", "0"],
    },
    {
      id: "REQ-PAUTH-3",
      claim: "The token value never appears in output or errors.",
      check: ["node", "-e", "0"],
    },
    {
      id: "REQ-PAUTH-4",
      claim: "Without SDLC_GH_TOKEN behaviour and error text stay unchanged.",
      check: ["node", "-e", "0"],
    },
  ],
  "allowed-files": [
    "src/commands/prework.js",
    "src/lib/contract-authority.js",
    "bin/lib/start-agent.mjs",
    "test/prework-auth.test.js",
  ],
};
const DESCRIPTION = `## Proof contract\n\n\`\`\`json\n${JSON.stringify(SCHEMA)}\n\`\`\``;
const tempDirs = [];

function makeTempSpec() {
  const dir = mkdtempSync(`${tmpdir()}/sdlc-pauth-`);
  tempDirs.push(dir);
  const spec = `${dir}/spec.md`;
  writeFileSync(spec, "spec\n");
  return spec;
}

function contents(value, json = true) {
  const text = json ? JSON.stringify(value) : value;
  return { type: "file", encoding: "base64", content: Buffer.from(text).toString("base64") };
}
function jsonBody(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => "application/json" },
    body: (async function* () {
      yield Buffer.from(JSON.stringify(body));
    })(),
  };
}
/** Fake api.github.com recording Authorization headers, origin, and redirect mode per call. */
function fakeGitHub({ status = 200, comments = [], credential = {} } = {}) {
  const calls = [];
  const fetcher = async (url, init = {}) => {
    const target = new URL(String(url));
    expect(target.origin).toBe("https://api.github.com");
    expect(init.redirect).toBe("error");
    calls.push({
      url: target.pathname + target.search,
      authorization: init.headers?.Authorization ?? null,
    });
    if (status !== 200) return jsonBody({ message: "rate limited" }, status);
    const path = target.pathname;
    let body;
    if (path === `/repos/${REPO}`) body = { full_name: REPO, default_branch: "main" };
    else if (path === `/repos/${REPO}/commits/main`) body = { sha: BASE };
    else if (path === `/repos/${REPO}/contents/rules/contract-grants.json`)
      body = contents({ v: 1, ledgerIssue: LEDGER });
    else if (path === `/repos/${REPO}/contents/rules/grant-credential.json`)
      body = contents(credential);
    else if (path === `/repos/${REPO}/contents/.sdlc/protected-paths`)
      body = contents("docs/private-example.md\n", false);
    else if (path === `/repos/${REPO}/issues/${LEDGER}`) body = { number: LEDGER };
    else if (path === `/repos/${REPO}/issues/${LEDGER}/comments`) body = comments;
    else return jsonBody({}, 404);
    return jsonBody(body);
  };
  return { calls, fetcher };
}
/** A signed, currently-valid contract grant comment plus its credential. */
function approvalFixture() {
  const auth = makeAuthenticator();
  const { hash } = parseContract(TICKET, DESCRIPTION);
  const now = Date.parse("2026-12-22T12:00:00.000Z");
  const identity = {
    kind: "contract",
    repo: REPO,
    ticket: TICKET,
    hash,
    approvedAt: new Date(now - 60_000).toISOString(),
    exp: new Date(now + 3_600_000).toISOString(),
  };
  const assertion = auth.assert({
    entries: [],
    exp: identity.exp,
    challenge: contractChallenge(identity),
  });
  delete assertion.entries;
  const line = encodeContractGrant({ ...assertion, ...identity });
  return {
    hash,
    now: () => now,
    credential: auth.credential,
    comments: [{ body: line, user: { login: "ledger-transport" } }],
  };
}
async function runPrework(env, { status = 200, comments = [], credential = {} } = {}) {
  const gh = fakeGitHub({ status, comments, credential });
  vi.stubGlobal("fetch", gh.fetcher);
  const stdout = vi.fn();
  const { run } = await import("../src/commands/prework.js");
  const result = await run(
    [TICKET, "--repo", REPO],
    { env, cwd: process.cwd(), stdout },
    { readInput: async () => DESCRIPTION, open: async () => {} },
  );
  return { result, calls: gh.calls, stdoutText: stdout.mock.calls.flat().join("\n") };
}
describe("prework and start-agent GitHub auth (JAM-382)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    while (tempDirs.length) rmSync(tempDirs.pop(), { recursive: true, force: true });
  });

  it("REQ-PAUTH-1 prework sends Authorization Bearer on every GitHub metadata call when SDLC_GH_TOKEN is set", async () => {
    const { result, calls } = await runPrework({ SDLC_GH_TOKEN: TOKEN });
    expect(result.exitCode).toBe(0);
    expect(calls.length).toBeGreaterThan(5);
    expect(calls.every((call) => call.authorization === `Bearer ${TOKEN}`)).toBe(true);
  });

  it("REQ-PAUTH-2 requireApprovedContract (start-agent contract check) sends Authorization Bearer when SDLC_GH_TOKEN is set", async () => {
    const grant = approvalFixture();
    const gh = fakeGitHub({ comments: grant.comments, credential: grant.credential });
    vi.stubGlobal("fetch", gh.fetcher);
    const parsed = await requireApprovedContract(
      { repo: REPO, ticket: TICKET, env: { SDLC_GH_TOKEN: TOKEN } },
      { readLinear: async () => DESCRIPTION, now: grant.now },
    );
    expect(parsed.hash).toBe(grant.hash);
    expect(gh.calls.length).toBeGreaterThan(5);
    expect(gh.calls.every((call) => call.authorization === `Bearer ${TOKEN}`)).toBe(true);
  });

  it("REQ-PAUTH-2 start-agent main forwards process env into its approved-contract check", async () => {
    const spec = makeTempSpec();
    const seen = [];
    const { main } = await import("../bin/lib/start-agent.mjs");
    await expect(
      main(
        [
          "--target",
          "host",
          "--repo",
          REPO,
          "--spec-file",
          spec,
          "--item",
          "1",
          "--ticket",
          TICKET,
        ],
        {
          approveContract: vi.fn(async (options) => {
            seen.push(options);
            throw new Error("stop after recording");
          }),
        },
      ),
    ).rejects.toThrow(
      `ticket ${TICKET} has no approved contract: run sdlc prework ${TICKET}`,
    );
    expect(seen.length).toBe(1);
    expect(seen[0].env).toBe(process.env);
  });

  it("REQ-PAUTH-3 a failing request (HTTP 403) never echoes the token in prework output and reports the status honestly", async () => {
    const { result, stdoutText } = await runPrework({ SDLC_GH_TOKEN: TOKEN }, { status: 403 });
    expect(result.exitCode).toBe(1);
    expect(result.errors[0]).toContain("HTTP 403");
    expect(result.errors[0]).not.toContain(TOKEN);
    expect(stdoutText).not.toContain(TOKEN);
  });

  it("REQ-PAUTH-3 requireApprovedContract on HTTP 403 distinguishes rate limiting from not-approved without echoing the token", async () => {
    const gh = fakeGitHub({ status: 403 });
    vi.stubGlobal("fetch", gh.fetcher);
    const error = await requireApprovedContract(
      { repo: REPO, ticket: TICKET, env: { SDLC_GH_TOKEN: TOKEN } },
      { readLinear: async () => DESCRIPTION, now: () => Date.now() },
    ).then(
      () => null,
      (caught) => caught,
    );
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toContain("HTTP 403");
    expect(error.message).not.toContain("has no approved contract");
    expect(error.message).not.toContain(TOKEN);
  });

  it("REQ-PAUTH-3 a malformed SDLC_GH_TOKEN fails closed: no anonymous request, never sent as a header and never echoed", async () => {
    for (const malformed of [
      MALFORMED,
      // Characters above 0xFF cannot be encoded as a fetch header value, so they
      // must behave as absent rather than fail the metadata call (CodeRabbit thread 1).
      "token-with-\u00e9\u4e2d\ud83d\ude00-value",
    ]) {
      const { result, calls, stdoutText } = await runPrework({
        SDLC_GH_TOKEN: malformed,
      });
      expect(result.exitCode).toBe(1);
      expect(result.errors[0]).toBe(
        "SDLC_GH_TOKEN (app installation token) is required for GitHub metadata reads",
      );
      expect(calls.length).toBe(0);
      expect(stdoutText).not.toContain(malformed);
      expect((result.errors ?? []).join("")).not.toContain(malformed);
    }
  });

  it("REQ-PAUTH-4 without SDLC_GH_TOKEN requests stay token-less (GH_TOKEN is not read) and the not-approved text is unchanged", async () => {
    const grant = approvalFixture();
    const gh = fakeGitHub({ comments: [], credential: grant.credential });
    vi.stubGlobal("fetch", gh.fetcher);
    await expect(
      requireApprovedContract(
        { repo: REPO, ticket: TICKET, env: { GH_TOKEN: "must-be-ignored" } },
        { readLinear: async () => DESCRIPTION, now: grant.now },
      ),
    ).rejects.toThrow(
      `ticket ${TICKET} has no approved contract: run sdlc prework ${TICKET}`,
    );
    expect(gh.calls.length).toBeGreaterThan(5);
    expect(gh.calls.every((call) => call.authorization === null)).toBe(true);
  });

  it("REQ-PAUTH-4 prework without SDLC_GH_TOKEN fails closed with no anonymous request", async () => {
    const networkFailure = vi.fn(async () => {
      throw new Error("network down");
    });
    vi.stubGlobal("fetch", networkFailure);
    const { run } = await import("../src/commands/prework.js");
    const result = await run(
      [TICKET, "--repo", REPO],
      { env: {}, cwd: process.cwd(), stdout: () => {} },
      { readInput: async () => DESCRIPTION, open: async () => {} },
    );
    expect(result.exitCode).toBe(1);
    expect(result.errors[0]).toBe(
      "SDLC_GH_TOKEN (app installation token) is required for GitHub metadata reads",
    );
    expect(networkFailure).not.toHaveBeenCalled();
    const refused = await runPrework({}, { status: 403 });
    expect(refused.result.errors[0]).toBe(
      "SDLC_GH_TOKEN (app installation token) is required for GitHub metadata reads",
    );
    expect(refused.calls.length).toBe(0);
  });

  it("REQ-PAUTH-5 prework on HTTP 401 with SDLC_GH_TOKEN blames the token honestly instead of the generic unavailable text", async () => {
    const { result, stdoutText } = await runPrework(
      { SDLC_GH_TOKEN: TOKEN },
      { status: 401 },
    );
    expect(result.exitCode).toBe(1);
    expect(result.errors[0]).toContain("HTTP 401");
    expect(result.errors[0]).toContain("SDLC_GH_TOKEN may be wrong or expired");
    expect(result.errors[0]).not.toContain(TOKEN);
    expect(stdoutText).not.toContain(TOKEN);
  });

  it("REQ-PAUTH-5 requireApprovedContract on HTTP 401 reports rejected credentials, not the misleading not-approved text", async () => {
    const gh = fakeGitHub({ status: 401 });
    vi.stubGlobal("fetch", gh.fetcher);
    const error = await requireApprovedContract(
      { repo: REPO, ticket: TICKET, env: { SDLC_GH_TOKEN: TOKEN } },
      { readLinear: async () => DESCRIPTION, now: () => Date.now() },
    ).then(
      () => null,
      (caught) => caught,
    );
    expect(error).toBeInstanceOf(ContractMetadataError);
    expect(error.message).toContain("HTTP 401");
    expect(error.message).toContain("SDLC_GH_TOKEN may be wrong or expired");
    expect(error.message).not.toContain("has no approved contract");
    expect(error.message).not.toContain(TOKEN);
  });

  it("REQ-PAUTH-5 any non-2xx authenticated metadata failure is honest, while token-less 500 keeps today's text", async () => {
    const gh = fakeGitHub({ status: 500 });
    vi.stubGlobal("fetch", gh.fetcher);
    const authenticated = await requireApprovedContract(
      { repo: REPO, ticket: TICKET, env: { SDLC_GH_TOKEN: TOKEN } },
      { readLinear: async () => DESCRIPTION, now: () => Date.now() },
    ).then(
      () => null,
      (caught) => caught,
    );
    expect(authenticated).toBeInstanceOf(ContractMetadataError);
    expect(authenticated.message).toContain("HTTP 500");
    expect(authenticated.message).not.toContain("has no approved contract");
    const tokenLess = await requireApprovedContract(
      { repo: REPO, ticket: TICKET, env: {} },
      { readLinear: async () => DESCRIPTION, now: () => Date.now() },
    ).then(
      () => null,
      (caught) => caught,
    );
    expect(tokenLess.message).toBe(
      `ticket ${TICKET} has no approved contract: run sdlc prework ${TICKET}`,
    );
  });

  it("REQ-PAUTH-5 429 variants: prework and requireApprovedContract report the rate limit honestly without echoing the token", async () => {
    const refused = await runPrework({ SDLC_GH_TOKEN: TOKEN }, { status: 429 });
    expect(refused.result.exitCode).toBe(1);
    expect(refused.result.errors[0]).toContain("HTTP 429");
    expect(refused.result.errors[0]).toContain("SDLC_GH_TOKEN may be rate-limited or lack access");
    expect(refused.result.errors[0]).not.toContain(TOKEN);
    const gh = fakeGitHub({ status: 429 });
    vi.stubGlobal("fetch", gh.fetcher);
    const error = await requireApprovedContract(
      { repo: REPO, ticket: TICKET, env: { SDLC_GH_TOKEN: TOKEN } },
      { readLinear: async () => DESCRIPTION, now: () => Date.now() },
    ).then(
      () => null,
      (caught) => caught,
    );
    expect(error).toBeInstanceOf(ContractMetadataError);
    expect(error.message).toContain("HTTP 429");
    expect(error.message).not.toContain("has no approved contract");
    expect(error.message).not.toContain(TOKEN);
  });

  it("REQ-PAUTH-5 start-agent main rethrows ContractMetadataError verbatim instead of the not-approved text", async () => {
    const spec = makeTempSpec();
    const honest = new ContractMetadataError(
      `ticket ${TICKET} approved-contract check unavailable: trusted contract metadata refused with HTTP 429; SDLC_GH_TOKEN may be rate-limited or lack access`,
    );
    const { main } = await import("../bin/lib/start-agent.mjs");
    await expect(
      main(
        [
          "--target",
          "host",
          "--repo",
          REPO,
          "--spec-file",
          spec,
          "--item",
          "1",
          "--ticket",
          TICKET,
        ],
        { approveContract: vi.fn(async () => { throw honest; }) },
      ),
    ).rejects.toThrow(honest);
  });

  // --- Neon blind review fixes (MUST-1, NICE-1..3) -------------------------

  it("REQ-PAUTH-3 launcherEnv strips SDLC_GH_TOKEN so orca, docker, and spawned workers never inherit it", () => {
    const scrubbed = launcherEnv({
      SDLC_GH_TOKEN: TOKEN,
      OPENCODE_API_KEY: "secret",
      PATH: "/usr/bin",
    });
    expect(scrubbed.SDLC_GH_TOKEN).toBeUndefined();
    expect(scrubbed.OPENCODE_API_KEY).toBeUndefined();
    expect(scrubbed.PATH).toBe("/usr/bin");
  });

  it("REQ-PAUTH-3 readLinearViaOrca strips SDLC_GH_TOKEN before spawning the orca linear subprocess", async () => {
    let seenEnv;
    const description = await readLinearViaOrca(TICKET, {
      env: { SDLC_GH_TOKEN: TOKEN, PATH: "/usr/bin" },
      execute: async (_cli, _args, options) => {
        seenEnv = options.env;
        return {
          stdout: JSON.stringify({
            ok: true,
            result: { issue: { identifier: TICKET, description: DESCRIPTION } },
          }),
        };
      },
    });
    expect(description).toBe(DESCRIPTION);
    expect(seenEnv).toBeDefined();
    expect(seenEnv.SDLC_GH_TOKEN).toBeUndefined();
    expect(seenEnv.PATH).toBe("/usr/bin");
  });

  it("REQ-PAUTH-3 boundedJSON redacts a fetcher error carrying a numeric status and token text instead of rethrowing it raw", async () => {
    const leakyFetcher = async () => {
      const err = new Error(`upstream rejected Authorization: Bearer ${TOKEN}`);
      err.status = 403;
      throw err;
    };
    const caught = await boundedJSON(
      `https://api.github.com/repos/${REPO}`,
      {},
      leakyFetcher,
    ).then(
      () => null,
      (error) => error,
    );
    expect(caught).toBeInstanceOf(Error);
    expect(caught.message).toBe("trusted contract metadata unavailable");
    expect(caught.message).not.toContain(TOKEN);
    expect(caught.status).toBeUndefined();
  });

  it("REQ-PAUTH-3 boundedJSON does not tag a 200 null-body response as HTTP 200 refusal", async () => {
    const nullBodyFetcher = async () => ({
      ok: true,
      status: 200,
      headers: { get: () => "application/json" },
      body: null,
    });
    vi.stubGlobal("fetch", nullBodyFetcher);
    const { run } = await import("../src/commands/prework.js");
    const result = await run(
      [TICKET, "--repo", REPO],
      { env: { SDLC_GH_TOKEN: TOKEN }, cwd: process.cwd(), stdout: () => {} },
      { readInput: async () => DESCRIPTION, open: async () => {} },
    );
    expect(result.exitCode).toBe(1);
    expect(result.errors[0]).toBe("trusted contract metadata unavailable");
    expect(result.errors[0]).not.toContain("HTTP 200");
    expect(result.errors[0]).not.toContain(TOKEN);
  });

  it("REQ-PAUTH-3 githubContractAPI directly sanitizes malformed tokens and only sends Bearer to api.github.com with redirect error", async () => {
    const seen = [];
    const fetcher = async (url, init = {}) => {
      const target = new URL(String(url));
      seen.push({
        origin: target.origin,
        redirect: init.redirect,
        authorization: init.headers?.Authorization ?? null,
      });
      return jsonBody({ ok: true });
    };
    await githubContractAPI(MALFORMED, fetcher)(`/repos/${REPO}`);
    await githubContractAPI(TOKEN, fetcher)(`/repos/${REPO}`);
    expect(seen).toEqual([
      { origin: "https://api.github.com", redirect: "error", authorization: null },
      { origin: "https://api.github.com", redirect: "error", authorization: `Bearer ${TOKEN}` },
    ]);
  });
});
