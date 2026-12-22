// @ts-check
import { describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { generateKeyPair, issueCert, publicB64 } from "../src/lib/attest.js";
import { run as proofRun } from "../src/commands/proof.js";
import { verifyRecord } from "../src/lib/proof-record.js";
import { evaluateContractGate } from "../src/lib/contract-gate.js";
import { parseContract } from "../src/lib/proof-contract.js";
import {
  contractChallenge,
  encodeContractGrant,
} from "../src/lib/contract-grant.js";
import { makeAuthenticator } from "./fixtures/soft-authenticator.js";

const REPO = "JamesMillerBlog/agent-tools";
const HEAD = "a".repeat(40);
const BASE = "b".repeat(40);
const IMAGE = `sha256:${"c".repeat(64)}`;
const TICKET = "JAM-359";
const HASH = "e".repeat(64);
const APPROVED_AT = "2026-12-21T11:59:00.000Z";
const NOW = Date.parse("2026-12-21T12:00:00.000Z");

function makeSigner() {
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
  const keyPem = container.privatePem;
  return {
    anchor: ca.publicB64,
    cert,
    keyPem,
    readAttestFile: async (/** @type {string} */ path) =>
      path.endsWith(".cert") ? JSON.stringify(cert) : keyPem,
  };
}

describe("sdlc proof run emits approved contract hash and ticket", () => {
  it("writes signed contract {ticket, hash, approvedAt} into proof record from identity", async () => {
    const signer = makeSigner();
    let written = /** @type {any} */ (null);
    const result = await proofRun(
      [
        "run",
        "--req",
        "REQ-CONTRACT-1",
        "--claim",
        "Contract hash is signed into proof record",
        "--evidence",
        "Unit test passes exit 0",
        "--why",
        "Proves recorder emits contract block",
        "--not-covered",
        "Live Linear read",
        "--source",
        "src/commands/proof.js#L1-L20",
        "--",
        "node",
        "-e",
        "0",
      ],
      { cwd: ".", env: {}, json: true, stdout: () => {}, stderr: () => {} },
      {
        now: () => NOW,
        readAttestFile: signer.readAttestFile,
        loadAnchor: async () => signer.anchor,
        repository: async () => ({
          repo: REPO,
          head: HEAD,
          base: BASE,
          image: IMAGE,
          ticket: TICKET,
          requirements: { "REQ-CONTRACT-1": "Contract hash is signed." },
          contract: { ticket: TICKET, hash: HASH, approvedAt: APPROVED_AT },
        }),
        privacy: async () => {},
        runCommand: async () => ({
          exitCode: 0,
          signal: null,
          stdout: "ok\n",
          stderr: "",
          truncated: false,
        }),
        writeRecord: async (_path, record) => {
          written = record;
        },
      },
    );

    expect(result.exitCode).toBe(0);
    expect(written).not.toBeNull();
    expect(written.contract).toEqual({
      ticket: TICKET,
      hash: HASH,
      approvedAt: APPROVED_AT,
    });
    expect(
      verifyRecord(written, {
        anchor: signer.anchor,
        at: NOW,
        repo: REPO,
        head: HEAD,
        image: IMAGE,
      }).ok,
    ).toBe(true);
  });

  it("gate rejects a signed record that omits the contract field", async () => {
    const auth = makeAuthenticator();
    const schema = {
      v: 1,
      requirements: [
        {
          id: "REQ-CONTRACT-1",
          claim: "Contract hash is signed.",
          check: ["node", "test.js"],
        },
      ],
      "allowed-files": ["src/commands/proof.js", "test/**"],
    };
    const description = `## Proof contract\n\`\`\`json\n${JSON.stringify(schema)}\n\`\`\``;
    const parsed = parseContract(TICKET, description);
    const exp = new Date(NOW + 3_600_000).toISOString();
    const identity = {
      kind: "contract",
      repo: REPO,
      ticket: TICKET,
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

    const recordWithoutContract = {
      repo: REPO,
      head: HEAD,
      ticket: TICKET,
      requirement: { id: "REQ-CONTRACT-1", text: "Contract hash is signed." },
      result: { status: "PASS", exitCode: 0 },
    };

    const gate = await evaluateContractGate(
      {
        repo: REPO,
        ticket: TICKET,
        prNumber: 98,
        baseSha: BASE,
        headSha: HEAD,
        files: [{ filename: "src/commands/proof.js", status: "modified" }],
        now: NOW,
      },
      {
        readLinear: async () => description,
        authority: async () => ({
          base: BASE,
          credential: auth.credential,
          locked: undefined,
          comments: [{ body: line }],
        }),
        loadProofs: async () => [recordWithoutContract],
        verifyRecord: async () => ({ ok: true, message: "ok" }),
      },
    );

    expect(gate.ok).toBe(false);
    expect(gate.exitCode).toBe(1);
    expect(gate.checks.find((c) => c.name === "proof:REQ-CONTRACT-1")).toMatchObject({
      status: "fail",
      message: expect.stringMatching(/contract (ticket|hash) mismatch/),
    });
  });

  it("rejects --contract-hash flag with invalid format", async () => {
    const signer = makeSigner();
    const result = await proofRun(
      [
        "run",
        "--req",
        "REQ-CONTRACT-1",
        "--claim",
        "Bad hash",
        "--evidence",
        "Unit test",
        "--why",
        "Validates flag",
        "--not-covered",
        "None",
        "--source",
        "src/commands/proof.js#L1-L20",
        "--contract-ticket",
        TICKET,
        "--contract-hash",
        "not-a-sha256",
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
        readAttestFile: signer.readAttestFile,
        loadAnchor: async () => signer.anchor,
        repository: async () => ({
          repo: REPO,
          head: HEAD,
          base: BASE,
          image: IMAGE,
          requirements: { "REQ-CONTRACT-1": "Contract hash is signed." },
        }),
        privacy: async () => {},
      },
    );
    expect(result.exitCode).toBe(2);
  });
});
