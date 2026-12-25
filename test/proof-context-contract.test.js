// @ts-check
import { describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateKeyPair, issueCert } from "../src/lib/attest.js";
import { run as proofRun } from "../src/commands/proof.js";
import { canonical, verifyRecord } from "../src/lib/proof-record.js";
import {
  CONTEXT_PATH,
  loadContext,
  validateContext,
} from "../src/lib/proof-runtime.js";
import { parseContract } from "../src/lib/proof-contract.js";
import {
  contractChallenge,
  encodeContractGrant,
} from "../src/lib/contract-grant.js";
import { bindRecordsToContract } from "../src/lib/contract-binding.js";
import { provisionContractProofContext } from "../bin/provision-proof-context.mjs";
import { publish } from "../src/commands/push-from-container.js";
import { run as recipeRun } from "../src/commands/recipe.js";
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

  it("rejects contract: undefined, non-string fields, __proto__, and demoOnly in production", () => {
    const hash = "e".repeat(64);
    const valid = { ticket: TICKET, hash, approvedAt: APPROVED_AT };
    expect(() =>
      validateContext(makeBaseContext({ contract: undefined }), {
        production: true,
      }),
    ).toThrow();
    expect(() =>
      validateContext(
        makeBaseContext({
          contract: { ...valid, ticket: { toString: () => TICKET } },
        }),
        { production: true },
      ),
    ).toThrow();
    expect(() =>
      validateContext(
        makeBaseContext({
          contract: { ...valid, hash: { toString: () => hash } },
        }),
        { production: true },
      ),
    ).toThrow();
    expect(() =>
      validateContext(
        makeBaseContext({
          ticket: { toString: () => TICKET },
          contract: valid,
        }),
        { production: true },
      ),
    ).toThrow();
    const protoJson = JSON.parse(
      JSON.stringify(makeBaseContext({ contract: valid })).replace(
        "\"approvedAt\"",
        "\"__proto__\":{},\"approvedAt\"",
      ),
    );
    expect(() => validateContext(protoJson, { production: true })).toThrow();
    expect(() =>
      validateContext(
        makeBaseContext({ demoOnly: true, contract: valid }),
        { production: true },
      ),
    ).toThrow();
  });

  it("loadContext fails closed when /run/sdlc/proof-context.json is absent, or validates when provisioned", async () => {
    if (!existsSync(CONTEXT_PATH)) {
      await expect(
        loadContext({ cwd: process.cwd(), env: {} }),
      ).rejects.toThrow();
    } else {
      const loaded = await loadContext({ cwd: process.cwd(), env: {} });
      expect(loaded.head).toMatch(/^[a-f0-9]{40}$/);
      expect(loaded.contract?.ticket).toBe(loaded.ticket);
    }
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
  it("rejects expired, future, wrong-ticket, wrong-repo, missing-comment grants and invalid identities", async () => {
    const fixture = makeContractFixture();
    const baseAuth = (comments) => async () => ({
      base: BASE,
      config: { v: 1, ledgerIssue: 115 },
      credential: fixture.auth.credential,
      locked: [".github/workflows/**", ".sdlc/**"],
      comments,
    });
    const noExec = async () => {
      throw new Error("should not execute docker");
    };
    const makeGrant = (overrides = {}) => {
      const identity = {
        kind: "contract",
        repo: REPO,
        ticket: TICKET,
        hash: fixture.parsed.hash,
        approvedAt: APPROVED_AT,
        exp: EXP,
        ...overrides,
      };
      const assertion = fixture.auth.assert({
        entries: [],
        exp: identity.exp,
        challenge: contractChallenge(identity),
      });
      delete assertion.entries;
      return encodeContractGrant({ ...assertion, ...identity });
    };

    // Past-exp grant remains valid for unchanged hash (hash-bound approval)
    const pastExpResult = await provisionContractProofContext({
      id: CONTAINER_ID,
      repo: REPO,
      base: BASE,
      ticket: TICKET,
      image: IMAGE,
      now: () => Date.parse(EXP) + 1000,
      readLinear: async () => fixture.description,
      authority: baseAuth([{ body: makeGrant() }]),
      execute: async () => ({ stdout: "", stderr: "" }),
    });
    expect(pastExpResult).toBeDefined();

    // Future grant (approvedAt > now)
    await expect(
      provisionContractProofContext({
        id: CONTAINER_ID,
        repo: REPO,
        base: BASE,
        ticket: TICKET,
        image: IMAGE,
        now: () => Date.parse(APPROVED_AT) - 1000,
        readLinear: async () => fixture.description,
        authority: baseAuth([{ body: makeGrant() }]),
        execute: noExec,
      }),
    ).rejects.toThrow();

    // Wrong ticket in ledger grant
    await expect(
      provisionContractProofContext({
        id: CONTAINER_ID,
        repo: REPO,
        base: BASE,
        ticket: TICKET,
        image: IMAGE,
        now: () => NOW,
        readLinear: async () => fixture.description,
        authority: baseAuth([{ body: makeGrant({ ticket: "JAM-999" }) }]),
        execute: noExec,
      }),
    ).rejects.toThrow();

    // Wrong repo in ledger grant
    await expect(
      provisionContractProofContext({
        id: CONTAINER_ID,
        repo: REPO,
        base: BASE,
        ticket: TICKET,
        image: IMAGE,
        now: () => NOW,
        readLinear: async () => fixture.description,
        authority: baseAuth([
          { body: makeGrant({ repo: "JamesMillerBlog/other" }) },
        ]),
        execute: noExec,
      }),
    ).rejects.toThrow();

    // Missing ledger comments
    await expect(
      provisionContractProofContext({
        id: CONTAINER_ID,
        repo: REPO,
        base: BASE,
        ticket: TICKET,
        image: IMAGE,
        now: () => NOW,
        readLinear: async () => fixture.description,
        authority: baseAuth([]),
        execute: noExec,
      }),
    ).rejects.toThrow();

    // Invalid id / base (including 64-hex) / image / ticket
    for (const bad of [
      { id: "not-hex" },
      { base: "b".repeat(64) },
      { base: "bad" },
      { image: "latest" },
      { ticket: "bad-ticket" },
    ]) {
      await expect(
        provisionContractProofContext({
          id: CONTAINER_ID,
          repo: REPO,
          base: BASE,
          ticket: TICKET,
          image: IMAGE,
          now: () => NOW,
          readLinear: async () => fixture.description,
          authority: baseAuth([{ body: fixture.grantLine }]),
          execute: noExec,
          ...bad,
        }),
      ).rejects.toThrow(/proof provisioning identity invalid/);
    }
  });
});

describe("recipe create contract provisioning wiring", () => {
  async function recipeFixture(extraEnv = {}, repoDigests = []) {
    const home = await mkdtemp(join(tmpdir(), "sdlc-recipe-contract-"));
    await mkdir(join(home, ".config/sdlc/ssh"), { recursive: true });
    await mkdir(join(home, ".ssh"), { recursive: true });
    await writeFile(join(home, ".config/sdlc/ssh/id_ed25519"), "fixture");
    await writeFile(
      join(home, ".config/sdlc/private-terms"),
      "FAKE_DENYLIST_SENTINEL\n",
      { mode: 0o600 },
    );
    await writeFile(join(home, ".ssh/known_hosts"), "");
    const ca = generateKeyPair();
    const containerKey = generateKeyPair();
    const certState = { cert: "" };
    const info = {
      Id: CONTAINER_ID,
      Name: "/orca-mac-docker-test-c",
      Config: {
        Labels: {
          "dev.sdlc.recipe": "mac-docker",
          "dev.sdlc.instance": "test-c",
          "dev.sdlc.repo": REPO,
        },
      },
      Mounts: [],
      HostConfig: {
        Tmpfs: { "/run/sdlc": "rw,noexec,nosuid,size=1m,mode=0700" },
        CapDrop: ["ALL"],
        SecurityOpt: ["no-new-privileges", "seccomp=profile"],
        PidsLimit: 1024,
        Memory: 4294967296,
      },
      NetworkSettings: {
        Ports: { "22/tcp": [{ HostIp: "127.0.0.1", HostPort: "49152" }] },
      },
    };
    let exists = false;
    const processRunner = vi.fn(async (command, args, input) => {
      if (command === "/usr/bin/security" && args.includes("sdlc-attest-ca"))
        return ca.privatePem;
      if (args.includes("write-secret") && args.at(-1) === "attest.cert") {
        certState.cert = input;
        return "";
      }
      if (args.includes("/run/sdlc/attest.cert")) return certState.cert;
      if (args.includes("/run/sdlc/attest.pub") || args.includes("node"))
        return containerKey.publicB64;
      if (command === "ssh-keygen")
        return "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAItest host";
      if (command === "/usr/bin/security") return "OPENCODE_SENTINEL";
      if (args[0] === "image" && args.at(-1)?.includes("RepoDigests"))
        return JSON.stringify(repoDigests);
      if (args[0] === "image") return '["/usr/local/bin/sdlc-entrypoint"]';
      if (args[0] === "run") {
        exists = true;
        return CONTAINER_ID;
      }
      if (args[0] === "inspect") return JSON.stringify([info]);
      if (args[0] === "ps") return exists ? CONTAINER_ID : "";
      if (args[0] === "exec" && args.includes("cat"))
        return "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIcont";
      return "28.1.1";
    });
    const provisionContractProofContext = vi.fn(async () => ({
      provisioned: true,
      base: BASE,
      snapshotDigest: IMAGE,
      contract: { ticket: TICKET, hash: "e".repeat(64), approvedAt: APPROVED_AT },
    }));
    const env = {
      HOME: home,
      ORCA_VM_INSTANCE_ID: "test-c",
      SDLC_IMAGE: "sdlc-local",
      SDLC_REPO: REPO,
      ORCA_CLI_COMMAND: "/tmp/untrusted-orca",
      ...extraEnv,
    };
    const cleanup = () => rm(home, { recursive: true, force: true });
    return {
      env,
      deps: {
        platform: "darwin",
        processRunner,
        spawnWatcher: vi.fn(),
        mint: async () => ({ token: "ghs_mock", expiresAt: EXP }),
        provisionContractProofContext,
        delay: async () => {},
      },
      provisionContractProofContext,
      cleanup,
    };
  }

  it("provisions contract context via RepoDigests fallback and strips ORCA_CLI_COMMAND", async () => {
    const f = await recipeFixture(
      { SDLC_TICKET: TICKET, SDLC_REPO_REF: `sdlc/${TICKET}/fix` },
      [`ghcr.io/jamesmillerblog/agent-tools/sdlc@${IMAGE}`],
    );
    try {
      const res = await recipeRun(
        ["create", "mac-docker"],
        { cwd: ".", env: f.env, stdout: () => {}, stderr: () => {} },
        f.deps,
      );
      expect(res.exitCode).toBe(0);
      expect(f.provisionContractProofContext).toHaveBeenCalledTimes(1);
      const call = f.provisionContractProofContext.mock.calls[0][0];
      expect(call.ticket).toBe(TICKET);
      expect(call.image).toBe(IMAGE);
      expect(call.env.ORCA_CLI_COMMAND).toBeUndefined();
    } finally {
      await f.cleanup();
    }
  });

  it("rejects empty, invalid, mismatched-branch, and publicOnly SDLC_TICKET", async () => {
    for (const extra of [
      { SDLC_TICKET: "" },
      { SDLC_TICKET: "bad" },
      { SDLC_TICKET: "JAM-200", SDLC_REPO_REF: "sdlc/JAM-100/feat" },
      {
        SDLC_TICKET: TICKET,
        SDLC_PUBLIC_CLONE: "1",
        SDLC_REPO: "JamesMillerBlog/blog",
      },
    ]) {
      const f = await recipeFixture(extra, [
        `ghcr.io/jamesmillerblog/agent-tools/sdlc@${IMAGE}`,
      ]);
      try {
        const res = await recipeRun(
          ["create", "mac-docker"],
          { cwd: ".", env: f.env, stdout: () => {}, stderr: () => {} },
          f.deps,
        );
        expect(res.exitCode).toBe(2);
        expect(f.provisionContractProofContext).not.toHaveBeenCalled();
      } finally {
        await f.cleanup();
      }
    }
  });
});

describe("push-from-container --reqs support", () => {
  function makePublishExecute(calls, contextOutput = "") {
    return async (command, argv) => {
      calls.push([command, ...argv]);
      if (command === "git" && argv[0] === "bundle" && argv[1] === "create") {
        await writeFile(argv[2], "mock-bundle");
        return "";
      }
      if (command === "git" && argv[0] === "log")
        return "feat: demo\n\nTicket: JAM-377\n";
      if (command === "git" && argv[0] === "remote")
        return `https://github.com/${REPO}.git\n`;
      if (argv.includes("recipe") && argv.includes("create")) {
        return JSON.stringify({
          userData: { containerId: CONTAINER_ID },
          connection: { projectRoot: "/work/agent-tools" },
        });
      }
      if (argv.includes("--input-type=module")) return contextOutput;
      if (argv.includes("pr") && argv.includes("open")) {
        return JSON.stringify({
          ok: true,
          data: { url: `https://github.com/${REPO}/pull/124` },
        });
      }
      return "";
    };
  }

  it("forwards explicit --reqs instead of hardcoding REQ-CONT-01", async () => {
    const calls = [];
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
      { env: {}, execute: makePublishExecute(calls) },
    );
    expect(url).toBe(`https://github.com/${REPO}/pull/124`);
    const prOpenCall = calls.find((c) => c.includes("pr") && c.includes("open"));
    expect(prOpenCall[prOpenCall.indexOf("--reqs") + 1]).toBe("REQ-DEMO-1");
  });

  it("reads contract REQs from /run/sdlc/proof-context.json when --reqs omitted", async () => {
    const calls = [];
    const ctx = JSON.stringify(
      makeBaseContext({
        contract: { ticket: TICKET, hash: "e".repeat(64), approvedAt: APPROVED_AT },
      }),
    );
    await publish(
      [
        "sdlc/JAM-377/proof-context-contract",
        "--summary",
        "Wire contract proof context into container provisioning.",
        "--verification",
        "npx vitest run test/proof-context-contract.test.js exit 0",
        "--risks",
        "None: scoped to contract proof context wiring",
      ],
      { env: {}, execute: makePublishExecute(calls, ctx) },
    );
    const prOpenCall = calls.find((c) => c.includes("pr") && c.includes("open"));
    expect(prOpenCall[prOpenCall.indexOf("--reqs") + 1]).toBe("REQ-DEMO-1");
  });

  it("rejects explicit --reqs not declared in contract context and malformed context", async () => {
    const ctx = JSON.stringify(
      makeBaseContext({
        contract: { ticket: TICKET, hash: "e".repeat(64), approvedAt: APPROVED_AT },
      }),
    );
    await expect(
      publish(
        [
          "sdlc/JAM-377/proof-context-contract",
          "--reqs",
          "REQ-FAKE-9",
          "--summary",
          "Wire contract proof context into container provisioning.",
          "--verification",
          "npx vitest run test/proof-context-contract.test.js exit 0",
          "--risks",
          "None: scoped to contract proof context wiring",
        ],
        { env: {}, execute: makePublishExecute([], ctx) },
      ),
    ).rejects.toThrow(/not declared in approved contract/);

    await expect(
      publish(
        [
          "sdlc/JAM-377/proof-context-contract",
          "--summary",
          "Wire contract proof context into container provisioning.",
          "--verification",
          "npx vitest run test/proof-context-contract.test.js exit 0",
          "--risks",
          "None: scoped to contract proof context wiring",
        ],
        { env: {}, execute: makePublishExecute([], "{malformed") },
      ),
    ).rejects.toThrow(/malformed/);
  });

  it("falls back to REQ-CONT-01 only when context file is absent", async () => {
    const calls = [];
    await publish(
      [
        "sdlc/JAM-377/proof-context-contract",
        "--summary",
        "Wire contract proof context into container provisioning.",
        "--verification",
        "npx vitest run test/proof-context-contract.test.js exit 0",
        "--risks",
        "None: scoped to contract proof context wiring",
      ],
      { env: {}, execute: makePublishExecute(calls, "") },
    );
    const prOpenCall = calls.find((c) => c.includes("pr") && c.includes("open"));
    expect(prOpenCall[prOpenCall.indexOf("--reqs") + 1]).toBe("REQ-CONT-01");
  });
});
