// @ts-check
// JAM-359 implementation acceptance. Synthetic memory-only signing and runner seams.
import { describe, expect, it, vi } from "vitest";
import { run as realRunProof } from "../src/commands/proof.js";
import { generateKeyPair, issueCert } from "../src/lib/attest.js";

const runProof = /** @type {any} */ (realRunProof);
const spec = it;
const HEAD = "a".repeat(40);
const IMAGE = `sha256:${"b".repeat(64)}`;
const NOW = 1800000000000;
// Entirely synthetic, memory-only signing material. No /run/sdlc or host secrets read.
const ca = generateKeyPair();
const container = generateKeyPair();
const cert = issueCert({
  caPem: ca.privatePem,
  repo: "owner/repo",
  cid: "c".repeat(64),
  pub: container.publicB64,
  now: NOW,
});

/** @param {{exitCode?: number, stdout?: string, signal?: string | null, privacyFailure?: boolean, signingAvailable?: boolean}} [options] */
function fixture({
  exitCode = 0,
  stdout = "claude-sonnet-5-5 medium\n",
  signal = null,
  privacyFailure = false,
  signingAvailable = true,
} = {}) {
  const records = new Map();
  const runCommand = vi.fn(async () => ({
    exitCode,
    stdout,
    stderr: "",
    signal,
  }));
  const privacy = vi.fn(async () => {
    if (privacyFailure) throw new Error("privacy scan refused");
  });
  const writeRecord = vi.fn(
    async (/** @type {string} */ path, /** @type {any} */ record) => {
      if (records.has(path)) throw new Error("record exists");
      records.set(path, structuredClone(record));
    },
  );
  const dependencies = {
    runCommand,
    privacy,
    writeRecord,
    now: () => NOW,
    repository: async () => ({ repo: "owner/repo", head: HEAD, image: IMAGE }),
    requirements: async () => ({
      "REQ-PROOF-1": "One proof for each requirement.",
      "REQ-PROOF-2": "Proof explains requirement, result and exact check.",
    }),
    readRecord: async (/** @type {string} */ path) =>
      structuredClone(records.get(path)),
    loadAnchor: async () => ca.publicB64,
    readAttestFile: async (/** @type {string} */ path) => {
      if (!signingAvailable) throw new Error("fixture signing unavailable");
      if (path === "/run/sdlc/attest.key") return container.privatePem;
      if (path === "/run/sdlc/attest.cert") return JSON.stringify(cert);
      throw new Error("unexpected synthetic attestation path");
    },
  };
  const context = {
    cwd: "/fixture",
    env: {},
    stdout: vi.fn(),
    stderr: vi.fn(),
    json: true,
  };
  const args = [
    "run",
    "--req",
    "REQ-PROOF-1",
    "--claim",
    "Host sonnet state picks claude-sonnet-5-5 medium",
    "--expect-exit",
    "0",
    "--expect-stdout",
    "claude-sonnet-5-5 medium\n",
    "--",
    "node",
    "check-model.mjs",
    "--state",
    "sonnet",
  ];
  return {
    records,
    runCommand,
    privacy,
    writeRecord,
    dependencies,
    context,
    args,
    invoke: (argv = args) => runProof(argv, context, dependencies),
    verify: (/** @type {string} */ path) =>
      runProof(["verify", "--record", path], context, dependencies),
  };
}

describe("proof run usage boundary controls", () => {
  it("refuses missing command delimiter before any runner or signing I/O", async () => {
    const f = fixture();
    const result = await f.invoke(["run", "--req", "REQ-PROOF-1"]);
    expect(result.exitCode).toBe(2);
    expect(result.errors.join(" ")).toContain("usage: sdlc proof run");
    expect(f.runCommand).not.toHaveBeenCalled();
    expect(f.writeRecord).not.toHaveBeenCalled();
  });
});

describe("REQ-PROOF-1/2/3: machine-recorded requirement proof", () => {
  spec(
    "creates one signed record per REQ, command, real exit and expected/actual assertions",
    async () => {
      const f = fixture();
      const result = await f.invoke();
      expect(result.exitCode).toBe(0);
      expect(f.runCommand).toHaveBeenCalledExactlyOnceWith(
        ["node", "check-model.mjs", "--state", "sonnet"],
        expect.objectContaining({
          cwd: "/fixture",
          maxOutputBytes: 65536,
          timeoutMs: 120000,
        }),
      );
      expect(f.privacy).toHaveBeenCalled();
      expect(f.writeRecord).toHaveBeenCalledTimes(1);
      expect(result.data.record).toMatchObject({
        v: 1,
        requirement: {
          id: "REQ-PROOF-1",
          text: "One proof for each requirement.",
        },
        claim: "Host sonnet state picks claude-sonnet-5-5 medium",
        repo: "owner/repo",
        head: HEAD,
        image: IMAGE,
        createdAt: NOW,
        command: {
          argv: ["node", "check-model.mjs", "--state", "sonnet"],
          cwd: ".",
        },
        result: {
          exitCode: 0,
          signal: null,
          stdout: "claude-sonnet-5-5 medium\n",
          stderr: "",
          status: "PASS",
          assertions: [
            { field: "exitCode", expected: 0, actual: 0, pass: true },
            {
              field: "stdout",
              expected: "claude-sonnet-5-5 medium\n",
              actual: "claude-sonnet-5-5 medium\n",
              pass: true,
            },
          ],
        },
        cert,
        sig: expect.any(String),
      });
      expect((await f.verify(result.data.path)).exitCode).toBe(0);
      const second = await f.invoke(
        f.args.map((value) =>
          value === "REQ-PROOF-1" ? "REQ-PROOF-2" : value,
        ),
      );
      expect(second.exitCode).toBe(0);
      expect(second.data.path).not.toBe(result.data.path);
      expect(f.records.size).toBe(2);
    },
  );

  spec.each(["ALL", "REQ-*", "REQ-PROOF-1,REQ-PROOF-2"])(
    "refuses catch-all %s before execution",
    async (/** @type {string} */ id) => {
      const f = fixture();
      const result = await f.invoke(
        f.args.map((value) => (value === "REQ-PROOF-1" ? id : value)),
      );
      expect(result.exitCode).toBe(2);
      expect(result.errors.join(" ")).toMatch(/exactly one requirement/);
      expect(f.runCommand).not.toHaveBeenCalled();
    },
  );

  spec(
    "refuses repeated --req rather than letting one record cover two requirements",
    async () => {
      const f = fixture();
      const result = await f.invoke([
        "run",
        "--req",
        "REQ-PROOF-1",
        "--req",
        "REQ-PROOF-2",
        "--",
        "node",
        "check.mjs",
      ]);
      expect(result.exitCode).toBe(2);
      expect(result.errors.join(" ")).toMatch(/exactly one requirement/);
      expect(f.runCommand).not.toHaveBeenCalled();
    },
  );

  spec("rejects a syntactically valid but undeclared requirement", async () => {
    const f = fixture();
    const result = await f.invoke(
      f.args.map((value) => (value === "REQ-PROOF-1" ? "REQ-OTHER-1" : value)),
    );
    expect(result.exitCode).toBe(2);
    expect(result.errors.join(" ")).toMatch(/undeclared requirement/);
    expect(f.runCommand).not.toHaveBeenCalled();
  });

  spec(
    "records failed output and nonzero exit without converting failure into PASS",
    async () => {
      const f = fixture({ exitCode: 7, stdout: "wrong model\n" });
      const result = await f.invoke();
      expect(result.exitCode).toBe(1);
      expect(f.writeRecord).toHaveBeenCalledTimes(1);
      expect(result.data.record.result).toMatchObject({
        exitCode: 7,
        stdout: "wrong model\n",
        status: "FAIL",
        assertions: [
          { field: "exitCode", expected: 0, actual: 7, pass: false },
          {
            field: "stdout",
            expected: "claude-sonnet-5-5 medium\n",
            actual: "wrong model\n",
            pass: false,
          },
        ],
      });
    },
  );

  spec("zero exit with wrong stdout still fails its assertion", async () => {
    const f = fixture({ stdout: "wrong model\n" });
    const result = await f.invoke();
    expect(result.exitCode).toBe(1);
    expect(result.data.record.result.status).toBe("FAIL");
    expect(result.data.record.result.assertions[1].pass).toBe(false);
  });

  spec(
    "signal termination cannot masquerade as a successful zero exit",
    async () => {
      const f = fixture({ signal: "SIGTERM" });
      const result = await f.invoke();
      expect(result.exitCode).toBe(1);
      expect(result.data.record.result).toMatchObject({
        signal: "SIGTERM",
        status: "FAIL",
      });
    },
  );

  spec(
    "privacy refusal persists no record and never reflects captured output",
    async () => {
      const f = fixture({
        privacyFailure: true,
        stdout: "SYNTHETIC_PRIVATE_MARKER",
      });
      const result = await f.invoke();
      expect(result.exitCode).toBe(1);
      expect(f.privacy).toHaveBeenCalled();
      expect(f.writeRecord).not.toHaveBeenCalled();
      expect(JSON.stringify(result)).not.toContain("SYNTHETIC_PRIVATE_MARKER");
    },
  );

  spec(
    "missing signing files fails closed before running command",
    async () => {
      const f = fixture({ signingAvailable: false });
      const result = await f.invoke();
      expect(result.exitCode).toBe(1);
      expect(result.errors.join(" ")).toMatch(/signing unavailable/);
      expect(f.runCommand).not.toHaveBeenCalled();
      expect(f.writeRecord).not.toHaveBeenCalled();
    },
  );

  spec(
    "bounded overflow records truncation and refuses exact-output success",
    async () => {
      const f = fixture({ stdout: "x".repeat(70000) });
      const result = await f.invoke();
      expect(result.exitCode).toBe(1);
      expect(
        Buffer.byteLength(result.data.record.result.stdout),
      ).toBeLessThanOrEqual(65536);
      expect(result.data.record.result.truncated).toBe(true);
      expect(result.data.record.result.status).toBe("FAIL");
    },
  );

  spec.each(["claim", "head", "stdout"])(
    "detects post-signing %s edits through real verification",
    async (/** @type {string} */ field) => {
      const f = fixture();
      const created = await f.invoke();
      expect(created.exitCode).toBe(0);
      expect((await f.verify(created.data.path)).exitCode).toBe(0);
      const edited = f.records.get(created.data.path);
      if (field === "stdout") edited.result.stdout = "edited after signing";
      else
        edited[field] =
          field === "head" ? "d".repeat(40) : "edited after signing";
      const result = await f.verify(created.data.path);
      expect(result.exitCode).toBe(1);
      expect(result.errors.join(" ")).toMatch(/signature/);
    },
  );

  spec(
    "rejects unsigned record, even if recorded status says PASS",
    async () => {
      const f = fixture();
      const created = await f.invoke();
      expect(created.exitCode).toBe(0);
      delete f.records.get(created.data.path).sig;
      const result = await f.verify(created.data.path);
      expect(result.exitCode).toBe(1);
      expect(result.errors.join(" ")).toMatch(/signature/);
    },
  );
});
