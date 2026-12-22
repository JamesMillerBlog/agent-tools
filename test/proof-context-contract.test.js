// @ts-check
import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { generateKeyPair, issueCert } from "../src/lib/attest.js";
import { run as proofRun } from "../src/commands/proof.js";
import { canonical, verifyRecord } from "../src/lib/proof-record.js";
import { validateContext } from "../src/lib/proof-runtime.js";
import { parseContract } from "../src/lib/proof-contract.js";
import {
  contractChallenge,
  encodeContractGrant,
} from "../src/lib/contract-grant.js";
import { bindRecordsToContract } from "../src/lib/contract-binding.js";
import { provisionContractProofContext } from "../bin/provision-proof-context.mjs";
import { publish } from "../src/commands/push-from-container.js";
import { makeAuthenticator } from "./fixtures/soft-authenticator.js";

const REPO = "JamesMillerBlog/agent-tools";
const HEAD = "a".repeat(40);
const BASE = "b".repeat(40);
const IMAGE = `sha256:${"c".repeat(64)}`;
const CONTAINER_ID = "d".repeat(64);
const TICKET = "JAM-377";
const APPROVED_AT = "2026-12-22T12:00:00.000Z";
const NOW = Date.parse("2026-12-22T12:05:00.000Z");
const EXP = "2026-12-23T12:00:00.000Z";
const CHECK_ARGV = ["node", "-e", "process.exit(0)"];

function makeContractFixture() {
  const auth = makeAuthenticator();
  const schema = {
    v: 1,
    requirements: [
      {
        id: "REQ-DEMO-1",
        claim: "Contract proof context is provisioned and emitted.",
        check: CHECK_ARGV,
      },
    ],
    "allowed-files": [
      "src/lib/proof-runtime.js",
      "src/commands/push-from-container.js",
      "test/**",
    ],
  };
  const description = `## Proof contract\n\`\`\`json\n${JSON.stringify(schema)}\n\`\`\``;
  const parsed = parseContract(TICKET, description);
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
  const grantLine = encodeContractGrant({ ...assertion, ...identity });
  return { auth, schema, description, parsed, grantLine };
}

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
  return {
    anchor: ca.publicB64,
    cert,
    keyPem: container.privatePem,
    readAttestFile: async (/** @type {string} */ path) =>
      path.endsWith(".cert") ? JSON.stringify(cert) : container.privatePem,
  };
}

function makeBaseContext(overrides = {}) {
  const requirements = {
    "REQ-DEMO-1": "Contract proof context is provisioned and emitted.",
  };
  const snapshotDigest = `sha256:${createHash("sha256").update(canonical(requirements)).digest("hex")}`;
  return {
    v: 1,
    repo: REPO,
    image: IMAGE,
    base: BASE,
    ticket: TICKET,
    requirements,
    snapshotDigest,
    source: `linear:${TICKET}#contract:${"e".repeat(64)}`,
    demoOnly: false,
    ...overrides,
  };
}

describe("validateContext optional contract field", () => {
  it("accepts a valid contract block in production mode", () => {
    const hash = "e".repeat(64);
    const ctx = makeBaseContext({
      contract: { ticket: TICKET, hash, approvedAt: APPROVED_AT },
    });
    expect(validateContext(ctx, { production: true })).toEqual(ctx);
  });

  it("rejects malformed contract shapes and mismatched ticket", () => {
    const hash = "e".repeat(64);
    const valid = { ticket: TICKET, hash, approvedAt: APPROVED_AT };
    for (const bad of [
      null,
      [],
      "not-an-object",
      { ...valid, extra: true },
      { ticket: TICKET, hash },
      { ticket: "BAD-TICKET", hash, approvedAt: APPROVED_AT },
      { ticket: "JAM-999", hash, approvedAt: APPROVED_AT },
      { ticket: TICKET, hash: "not-hex", approvedAt: APPROVED_AT },
      { ticket: TICKET, hash: hash.slice(0, 63), approvedAt: APPROVED_AT },
      {
        ticket: TICKET,
        hash,
        approvedAt: "2026-12-22T12:00:00Z",
      },
      { ticket: TICKET, hash, approvedAt: "not-a-date" },
    ]) {
      expect(() =>
        validateContext(makeBaseContext({ contract: bad }), {
          production: true,
        }),
      ).toThrow();
    }
  });

  it("legacy context without contract remains valid", () => {
    const ctx = makeBaseContext();
    expect(validateContext(ctx, { production: true })).toEqual(ctx);
  });
});

describe("contract proof-context provisioning and end-to-end binding", () => {
  it("provisions /run/sdlc/proof-context.json from approved ledger comment, emits signed record, and passes bindRecordsToContract", async () => {
    const fixture = makeContractFixture();
    const signer = makeSigner();
    let provisionedBytes = "";
    let provisionedArgs = /** @type {string[]} */ ([]);

    const provisioned = await provisionContractProofContext({
      id: CONTAINER_ID,
      repo: REPO,
      base: BASE,
      ticket: TICKET,
      image: IMAGE,
      now: () => NOW,
      readLinear: async () => fixture.description,
      authority: async () => ({
        base: BASE,
        config: { v: 1, ledgerIssue: 115 },
        credential: fixture.auth.credential,
        locked: [".github/workflows/**", ".sdlc/**"],
        comments: [{ body: fixture.grantLine }],
      }),
      execute: async (args, bytes) => {
        provisionedArgs = args;
        provisionedBytes = String(bytes);
      },
    });

    expect(provisioned.provisioned).toBe(true);
    expect(provisioned.contract).toEqual({
      ticket: TICKET,
      hash: fixture.parsed.hash,
      approvedAt: APPROVED_AT,
    });
    expect(provisionedArgs.join(" ")).toContain("/run/sdlc/proof-context.json");
    const identity = validateContext(JSON.parse(provisionedBytes), {
      production: true,
    });

    let written = /** @type {any} */ (null);
    const runResult = await proofRun(
      [
        "run",
        "--req",
        "REQ-DEMO-1",
        "--claim",
        "Contract proof context is provisioned and emitted.",
        "--evidence",
        "End-to-end test passes exit 0",
        "--why",
        "Proves provisioned context flows through proof run into signed contract record",
        "--not-covered",
        "Live GitHub Actions replay",
        "--source",
        "src/lib/proof-runtime.js#L1-L40",
        "--",
        ...CHECK_ARGV,
      ],
      { cwd: ".", env: {}, json: true, stdout: () => {}, stderr: () => {} },
      {
        now: () => NOW,
        readAttestFile: signer.readAttestFile,
        loadAnchor: async () => signer.anchor,
        repository: async () => ({ ...identity, head: HEAD }),
        privacy: async () => {},
        runCommand: async () => ({
          exitCode: 0,
          signal: null,
          stdout: "",
          stderr: "",
          truncated: false,
        }),
        writeRecord: async (_path, record) => {
          written = record;
        },
      },
    );

    expect(runResult.exitCode).toBe(0);
    expect(written.contract).toEqual({
      ticket: TICKET,
      hash: fixture.parsed.hash,
      approvedAt: APPROVED_AT,
    });

    const binding = await bindRecordsToContract(
      {
        repo: REPO,
        ticket: TICKET,
        hash: fixture.parsed.hash,
        approvedAt: APPROVED_AT,
        requirements: fixture.schema.requirements,
      },
      [written],
      {
        headSha: HEAD,
        verifyRecord: async (record, expected) =>
          verifyRecord(record, {
            anchor: signer.anchor,
            at: NOW,
            repo: expected.repo,
            head: expected.head,
            image: IMAGE,
          }),
      },
    );

    expect(binding.ok).toBe(true);
    expect(binding.verified).toHaveLength(1);
  });

  it("rejects provisioning when ledger comment hash does not match contract", async () => {
    const fixture = makeContractFixture();
    const tamperedSchema = {
      ...fixture.schema,
      requirements: [
        {
          id: "REQ-DEMO-1",
          claim: "Tampered claim not signed by ledger grant.",
          check: CHECK_ARGV,
        },
      ],
    };
    const tamperedDescription = `## Proof contract\n\`\`\`json\n${JSON.stringify(tamperedSchema)}\n\`\`\``;
    await expect(
      provisionContractProofContext({
        id: CONTAINER_ID,
        repo: REPO,
        base: BASE,
        ticket: TICKET,
        image: IMAGE,
        now: () => NOW,
        readLinear: async () => tamperedDescription,
        authority: async () => ({
          base: BASE,
          config: { v: 1, ledgerIssue: 115 },
          credential: fixture.auth.credential,
          locked: [".github/workflows/**", ".sdlc/**"],
          comments: [{ body: fixture.grantLine }],
        }),
        execute: async () => {
          throw new Error("should not execute docker");
        },
      }),
    ).rejects.toThrow();
  });

  it("missing contract in context emits no contract block (legacy path unchanged)", async () => {
    const signer = makeSigner();
    const identity = validateContext(makeBaseContext(), { production: true });
    let written = /** @type {any} */ (null);
    const runResult = await proofRun(
      [
        "run",
        "--req",
        "REQ-DEMO-1",
        "--claim",
        "Legacy context without contract",
        "--evidence",
        "Test exit 0",
        "--why",
        "Verifies legacy path emits no contract field",
        "--not-covered",
        "Contract binding",
        "--source",
        "src/lib/proof-runtime.js#L1-L40",
        "--",
        ...CHECK_ARGV,
      ],
      { cwd: ".", env: {}, json: true, stdout: () => {}, stderr: () => {} },
      {
        now: () => NOW,
        readAttestFile: signer.readAttestFile,
        loadAnchor: async () => signer.anchor,
        repository: async () => ({ ...identity, head: HEAD }),
        privacy: async () => {},
        runCommand: async () => ({
          exitCode: 0,
          signal: null,
          stdout: "",
          stderr: "",
          truncated: false,
        }),
        writeRecord: async (_path, record) => {
          written = record;
        },
      },
    );

    expect(runResult.exitCode).toBe(0);
    expect(written.contract).toBeUndefined();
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
});

describe("push-from-container --reqs support", () => {
  it("forwards explicit --reqs instead of hardcoding REQ-CONT-01", async () => {
    /** @type {string[][]} */
    const calls = [];
    const execute = async (command, argv) => {
      calls.push([command, ...argv]);
      if (command === "git" && argv[0] === "bundle" && argv[1] === "create") {
        await writeFile(argv[2], "mock-bundle");
        return "";
      }
      if (command === "git" && argv[0] === "log") return "feat: demo\n\nTicket: JAM-377\n";
      if (command === "git" && argv[0] === "remote") return `https://github.com/${REPO}.git\n`;
      if (argv.includes("recipe") && argv.includes("create")) {
        return JSON.stringify({
          userData: { containerId: CONTAINER_ID },
          connection: { projectRoot: "/work/agent-tools" },
        });
      }
      if (argv.includes("pr") && argv.includes("open")) {
        return JSON.stringify({
          ok: true,
          data: { url: `https://github.com/${REPO}/pull/124` },
        });
      }
      return "";
    };

    const url = await publish(
      [
        "sdlc/JAM-377/proof-context-contract",
        "--reqs",
        "REQ-DEMO-1",
        "--summary",
        "Wire contract proof context into container provisioning.",
        "--verification",
        "npx vitest run test/proof-context-contract.test.js exit 0",
        "--risks",
        "None: scoped to contract proof context wiring",
      ],
      { env: {}, execute },
    );
    expect(url).toBe(`https://github.com/${REPO}/pull/124`);
    const prOpenCall = calls.find((c) => c.includes("pr") && c.includes("open"));
    expect(prOpenCall).toBeDefined();
    const reqsIdx = prOpenCall.indexOf("--reqs");
    expect(prOpenCall[reqsIdx + 1]).toBe("REQ-DEMO-1");
  });
});
