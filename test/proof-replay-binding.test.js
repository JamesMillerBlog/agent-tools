// @ts-check
// Real integration tests binding PR 108 (proof-replay) to PR 98's single shared
// src/lib/contract-binding.js module. Only network edges are injected.
import { describe, expect, it, vi } from "vitest";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeAuthenticator } from "./fixtures/soft-authenticator.js";
import { generateKeyPair, issueCert } from "../src/lib/attest.js";
import { evaluateResult, recorderKey, signRecord } from "../src/lib/proof-record.js";
import { parseContract } from "../src/lib/proof-contract.js";
import { contractChallenge, encodeContractGrant } from "../src/lib/contract-grant.js";
import {
  bindRecordsToContract,
  loadApprovedContract,
  resolveTrustedTicket,
  verifyTrustedBase,
} from "../src/lib/contract-binding.js";
import { prepareReplayInputs } from "../src/lib/proof-replay-prepare.js";
import { resolveReplayTarget } from "../src/lib/proof-replay-event.js";
import {
  buildDockerReplayArgs,
  validateDockerReplayArgs,
} from "../src/lib/proof-replay-runner.js";
import {
  DEFAULT_REPLAY_CONFIG,
  evaluateReplayGate,
  fetchRunManifest,
  verifyReplayRun,
} from "../src/lib/proof-replay-verify.js";

const REPO = "JamesMillerBlog/agent-tools";
const TICKET = "JAM-359";
const TRUSTED_SHA = "b".repeat(40);
const HEAD = "a".repeat(40);
const IMAGE = `sha256:${"c".repeat(64)}`;
const NOW = Date.parse("2026-12-21T12:00:00.000Z");
const APPROVED_AT = new Date(NOW - 60_000).toISOString();
const EXP = new Date(NOW + 3_600_000).toISOString();
const CHECK = ["node", "-e", "process.stdout.write('ok' + String.fromCharCode(10))"];
const SCHEMA = {
  v: 1,
  requirements: [{ id: "REQ-PROOF-4", claim: "Exact argv runs in docker.", check: CHECK }],
  "allowed-files": ["src/lib/proof-replay-*.js"],
};
const DESCRIPTION = `## Proof contract\n\`\`\`json\n${JSON.stringify(SCHEMA)}\n\`\`\``;
const RUN_ID = "12345";
const JOB_ID = "67890";
const REPLAY_URL = `https://github.com/${REPO}/actions/runs/${RUN_ID}/job/${JOB_ID}#step:7:1`;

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

function makeContractFixture() {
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
  const assertion = auth.assert({ entries: [], exp: EXP, challenge: contractChallenge(identity) });
  delete assertion.entries;
  const line = encodeContractGrant({ ...assertion, ...identity });
  const fetcher = vi.fn(async (url) => {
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
  return { parsed, fetcher, auth };
}

function makeRecord(parsed, { argv = CHECK, approvedAt = APPROVED_AT, hash = parsed.hash, ticket = TICKET } = {}) {
  return signRecord(
    {
      v: 1,
      requirement: { id: "REQ-PROOF-4", text: "Exact argv runs in docker." },
      claim: "Exact argv runs in docker.",
      repo: REPO,
      head: HEAD,
      image: IMAGE,
      createdAt: NOW,
      command: { argv, cwd: "." },
      result: evaluateResult({ exitCode: 0, stdout: "ok\n", stderr: "", signal: null }),
      contract: { ticket, hash, approvedAt },
      cert,
    },
    key,
  );
}

describe("PR 108 delegates all contract binding to PR 98 contract-binding.js", () => {
  it("exports expected shared module functions and executes real loadApprovedContract + bindRecordsToContract via prepareReplayInputs", async () => {
    expect(typeof resolveTrustedTicket).toBe("function");
    expect(typeof verifyTrustedBase).toBe("function");
    expect(typeof loadApprovedContract).toBe("function");
    expect(typeof bindRecordsToContract).toBe("function");

    const { parsed, fetcher } = makeContractFixture();
    const contractResult = await loadApprovedContract(
      {
        repo: REPO,
        ticket: TICKET,
        trustedSha: TRUSTED_SHA,
        baseRef: "main",
        defaultBranch: "main",
        linearKey: "lin-test-key",
        githubToken: "gh-test-token",
        now: NOW,
      },
      { fetcher },
    );
    expect(contractResult.ok).toBe(true);
    expect(contractResult.hash).toBe(parsed.hash);

    const dir = await mkdtemp(join(tmpdir(), "sdlc-cb-prep-"));
    try {
      const goodRec = makeRecord(parsed);
      const url = `https://github.com/${REPO}/blob/${TRUSTED_SHA}/108/r4.json`;
      const res = await prepareReplayInputs(
        {
          repo: REPO,
          contractResult,
          recordsDir: dir,
          recordUrls: [url],
          headSha: HEAD,
        },
        { downloadRecord: async () => goodRec },
      );
      expect(res.ok).toBe(true);
      expect(res.reqs).toEqual(["REQ-PROOF-4"]);
      expect(res.contractHash).toBe(parsed.hash);
      expect((await readdir(dir)).filter((f) => f.endsWith(".json"))).toHaveLength(1);

      // MUST-2: tampered command.argv !== req.check must FAIL via bindRecordsToContract
      const badArgv = await prepareReplayInputs(
        {
          repo: REPO,
          contractResult,
          recordsDir: join(dir, "bad-argv"),
          recordUrls: [url],
          headSha: HEAD,
        },
        { downloadRecord: async () => makeRecord(parsed, { argv: ["node", "-e", "process.exit(0)"] }) },
      );
      expect(badArgv.ok).toBe(false);
      expect(badArgv.message).toMatch(/argv|check/i);

      // MUST-2: mismatched approvedAt must FAIL via bindRecordsToContract
      const badApproved = await prepareReplayInputs(
        {
          repo: REPO,
          contractResult,
          recordsDir: join(dir, "bad-approved"),
          recordUrls: [url],
          headSha: HEAD,
        },
        { downloadRecord: async () => makeRecord(parsed, { approvedAt: "2020-01-01T00:00:00.000Z" }) },
      );
      expect(badApproved.ok).toBe(false);
      expect(badApproved.message).toMatch(/approvedAt/i);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("MUST-3: resolveReplayTarget enforces pr.base.ref === defaultBranch via verifyTrustedBase", async () => {
    const res = await resolveReplayTarget(
      {
        eventName: "workflow_run",
        event: {
          workflow_run: {
            event: "pull_request",
            head_sha: HEAD,
            head_repository: { full_name: REPO },
            path: ".github/workflows/self-gate.yml",
            name: "sdlc",
            pull_requests: [{ number: 108 }],
          },
        },
        repo: REPO,
        defaultBranch: "main",
        expectedWorkflowPath: ".github/workflows/self-gate.yml",
        expectedWorkflowName: "sdlc",
        token: "t",
      },
      {
        fetch: async () => ({
          ok: true,
          status: 200,
          json: async () => ({
            number: 108,
            head: { sha: HEAD, repo: { full_name: REPO } },
            base: { sha: TRUSTED_SHA, ref: "evil-non-default-branch" },
          }),
        }),
      },
    );
    expect(res.ok).toBe(false);
    expect(res.message).toMatch(/default branch/i);
  });

  it("NICE-1: fetchRunManifest throws truncation error when pagination hits maxPages before total_count", async () => {
    await expect(
      fetchRunManifest(
        REPO,
        RUN_ID,
        { token: "t", maxPages: 1 },
        {
          fetch: async () => ({
            ok: true,
            status: 200,
            json: async () => ({
              total_count: 500,
              artifacts: [{ id: 1, name: "other", expired: false, size_in_bytes: 10 }],
            }),
          }),
        },
      ),
    ).rejects.toThrow(/truncat|incomplete|maxPages/i);
  });

  it("NICE-3: evaluateReplayGate rejects duplicate local.requirementId entries", async () => {
    const res = await evaluateReplayGate(
      {
        repo: REPO,
        prNumber: 108,
        headSha: HEAD,
        requirements: ["REQ-A", "REQ-B"],
        replayUrl: REPLAY_URL,
        replayResults: [
          { requirementId: "REQ-A", verdict: "PASS" },
          { requirementId: "REQ-A", verdict: "PASS" },
        ],
        config: { ...DEFAULT_REPLAY_CONFIG, enabled: true },
        token: "t",
      },
      {
        fetch: async (url) => {
          if (String(url).includes("/actions/runs/")) {
            return {
              ok: true,
              status: 200,
              json: async () => ({
                id: Number(RUN_ID),
                path: ".github/workflows/proof-replay.yml",
                event: "workflow_run",
                head_branch: "main",
                head_sha: TRUSTED_SHA,
                repository: { full_name: REPO },
                status: "completed",
                conclusion: "success",
              }),
            };
          }
          return {
            ok: true,
            status: 200,
            json: async () => ({
              id: Number(JOB_ID),
              run_id: Number(RUN_ID),
              name: "replay",
              status: "completed",
              conclusion: "success",
            }),
          };
        },
        fetchManifest: async () => ({
          v: 1,
          ok: true,
          pr: 108,
          head: HEAD,
          replayUrl: REPLAY_URL,
          count: 2,
          results: [
            { requirementId: "REQ-A", verdict: "PASS", runner: { head: HEAD, replayUrl: REPLAY_URL } },
            { requirementId: "REQ-B", verdict: "PASS", runner: { head: HEAD, replayUrl: REPLAY_URL } },
          ],
        }),
      },
    );
    expect(res.status).toBe("fail");
    expect(res.message).toMatch(/duplicate/i);
  });

  it("NICE-2: verifyReplayRun rejects mismatched contractHash when expected", async () => {
    const res = await verifyReplayRun(
      REPLAY_URL,
      {
        repo: REPO,
        prNumber: 108,
        headSha: HEAD,
        contractHash: "d".repeat(64),
        trustedRef: "refs/heads/main",
        workflowPath: ".github/workflows/proof-replay.yml",
        jobNamePrefix: "replay",
        token: "t",
      },
      {
        fetch: async (url) => {
          if (String(url).includes("/actions/runs/")) {
            return {
              ok: true,
              status: 200,
              json: async () => ({
                id: Number(RUN_ID),
                path: ".github/workflows/proof-replay.yml",
                event: "workflow_run",
                head_branch: "main",
                head_sha: TRUSTED_SHA,
                repository: { full_name: REPO },
                status: "completed",
                conclusion: "success",
              }),
            };
          }
          return {
            ok: true,
            status: 200,
            json: async () => ({
              id: Number(JOB_ID),
              run_id: Number(RUN_ID),
              name: "replay",
              status: "completed",
              conclusion: "success",
            }),
          };
        },
        fetchManifest: async () => ({
          v: 1,
          ok: true,
          pr: 108,
          head: HEAD,
          contractHash: "f".repeat(64),
          replayUrl: REPLAY_URL,
          count: 1,
          results: [{ requirementId: "REQ-PROOF-4", verdict: "PASS", runner: { head: HEAD, replayUrl: REPLAY_URL } }],
        }),
      },
    );
    expect(res.ok).toBe(false);
    expect(res.message).toMatch(/contract/i);
  });

  it("NICE-5: rejects newline or /var/run in --mount and leading dash in buildDockerReplayArgs argv[0]", () => {
    const base = buildDockerReplayArgs({
      image: IMAGE,
      sourceDir: "/work/pr-head",
      argv: ["node", "-e", "process.exit(0)"],
      containerName: "sdlc-replay-n5",
    });
    const withNl = [...base];
    withNl[withNl.indexOf("--mount") + 1] = "type=bind,src=/work/pr-head\n,dst=/work/repo,readonly";
    expect(() => validateDockerReplayArgs(withNl, IMAGE)).toThrow(/mount/i);

    const withVarRun = [...base];
    withVarRun[withVarRun.indexOf("--mount") + 1] = "type=bind,src=/var/run,dst=/work/repo,readonly";
    expect(() => validateDockerReplayArgs(withVarRun, IMAGE)).toThrow(/mount/i);

    expect(() =>
      buildDockerReplayArgs({
        image: IMAGE,
        sourceDir: "/work/pr-head",
        argv: ["-c", "echo hi"],
        containerName: "sdlc-replay-n5-dash",
      }),
    ).toThrow(/argv/i);
  });
});
