// @ts-check
import { describe, expect, it } from "vitest";
import { mkdtemp, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateKeyPair, issueCert } from "../src/lib/attest.js";
import {
  canonical,
  evaluateResult,
  recorderKey,
  recordId,
  signRecord,
} from "../src/lib/proof-record.js";
import {
  buildCleanEnv,
  digestStdout,
  replayRecord,
  replayRecords,
} from "../src/lib/proof-replay-runner.js";
import { runCommand as directRunCommand } from "../src/lib/proof-runtime.js";
import { run as proofCommand } from "../src/commands/proof.js";

const NOW = 1800000000000;
const REPO = "JamesMillerBlog/agent-tools";
const HEAD = "a".repeat(40);
const BASE = "b".repeat(40);
const IMAGE = `sha256:${"c".repeat(64)}`;
const CONTRACT_HASH = `sha256:${"d".repeat(64)}`;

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

function makeRecord(overrides = {}) {
  const argv = overrides.argv ?? ["node", "-e", "process.stdout.write('ok' + String.fromCharCode(10))"];
  const result =
    overrides.result ??
    evaluateResult(
      { exitCode: 0, stdout: "ok\n", stderr: "", signal: null },
      overrides.expectStdout !== undefined ? { stdout: overrides.expectStdout } : {},
    );
  const payload = {
    v: 1,
    requirement: overrides.requirement ?? {
      id: "REQ-PROOF-4",
      text: "Trusted CI replays every check on the PR head.",
    },
    claim: overrides.claim ?? "Fixture check exits 0 with ok",
    repo: overrides.repo ?? REPO,
    head: overrides.head ?? HEAD,
    image: overrides.image ?? IMAGE,
    createdAt: overrides.createdAt ?? NOW,
    command: { argv, cwd: "." },
    result,
    cert: overrides.cert ?? cert,
  };
  return signRecord(payload, overrides.key ?? key);
}

describe("buildCleanEnv", () => {
  it("strips secrets, tokens, and arbitrary host env vars", () => {
    const clean = buildCleanEnv({
      PATH: "/usr/local/bin:/usr/bin:/bin",
      GH_TOKEN: "ghp_secret",
      GITHUB_TOKEN: "ghs_secret",
      LINEAR_READ_KEY: "lin_secret",
      SDLC_ATTEST_KEY: "pem_secret",
      AWS_SECRET_ACCESS_KEY: "aws_secret",
      CUSTOM_SECRET: "do-not-pass",
    });
    expect(clean.GH_TOKEN).toBeUndefined();
    expect(clean.GITHUB_TOKEN).toBeUndefined();
    expect(clean.LINEAR_READ_KEY).toBeUndefined();
    expect(clean.SDLC_ATTEST_KEY).toBeUndefined();
    expect(clean.AWS_SECRET_ACCESS_KEY).toBeUndefined();
    expect(clean.CUSTOM_SECRET).toBeUndefined();
    expect(clean.CI).toBe("1");
    expect(clean.NO_COLOR).toBe("1");
    expect(clean.HOME).toBe("/tmp");
    expect(clean.npm_config_offline).toBe("true");
  });
});

describe("digestStdout", () => {
  it("normalizes CRLF to LF and computes sha256 digest", () => {
    const d1 = digestStdout("hello\r\nworld\r\n");
    const d2 = digestStdout("hello\nworld\n");
    expect(d1).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect(d1).toBe(d2);
  });
});

describe("replayRecord (unit, injected exec)", () => {
  const baseOpts = () => ({
    anchor: ca.publicB64,
    at: NOW,
    repo: REPO,
    head: HEAD,
    image: IMAGE,
    headDir: "/work/head",
    baseDir: "/work/base",
    timeoutMs: 30000,
    env: { GH_TOKEN: "must-not-leak", PATH: "/usr/bin:/bin" },
  });

  it("returns PASS when signature, head, exit code and stdout match", async () => {
    const record = makeRecord({ expectStdout: "ok\n" });
    let capturedEnv = null;
    const result = await replayRecord(record, baseOpts(), {
      runCommand: async (_argv, opts) => {
        capturedEnv = opts.env;
        return { exitCode: 0, signal: null, stdout: "ok\n", stderr: "", truncated: false, error: false };
      },
      now: () => NOW + 10,
    });
    expect(result.verdict).toBe("PASS");
    expect(result.recordId).toBe(recordId(record));
    expect(result.requirementId).toBe("REQ-PROOF-4");
    expect(result.expectedExit).toBe(0);
    expect(result.observedExit).toBe(0);
    expect(result.expectedStdoutDigest).toBe(digestStdout("ok\n"));
    expect(result.observedStdoutDigest).toBe(digestStdout("ok\n"));
    expect(result.durationMs).toBeGreaterThanOrEqual(0);
    expect(capturedEnv.GH_TOKEN).toBeUndefined();
    expect(JSON.stringify(result)).not.toContain("must-not-leak");
    expect(JSON.stringify(result)).not.toContain("GH_TOKEN");
  });

  it("rejects tampered record (signature mismatch)", async () => {
    const record = makeRecord();
    const tampered = { ...record, claim: "Tampered claim" };
    let called = false;
    const result = await replayRecord(tampered, baseOpts(), {
      runCommand: async () => {
        called = true;
        return { exitCode: 0, signal: null, stdout: "ok\n", stderr: "", truncated: false, error: false };
      },
    });
    expect(result.verdict).toBe("FAIL");
    expect(result.reason).toMatch(/signature/i);
    expect(called).toBe(false);
  });

  it("rejects head SHA mismatch without executing command", async () => {
    const record = makeRecord({ head: "f".repeat(40) });
    let called = false;
    const result = await replayRecord(record, baseOpts(), {
      runCommand: async () => {
        called = true;
        return { exitCode: 0, signal: null, stdout: "ok\n", stderr: "", truncated: false, error: false };
      },
    });
    expect(result.verdict).toBe("FAIL");
    expect(result.reason).toMatch(/head/i);
    expect(called).toBe(false);
  });

  it("rejects contract hash mismatch when expected contractHash is provided", async () => {
    const record = makeRecord();
    const result = await replayRecord(
      record,
      { ...baseOpts(), contractHash: CONTRACT_HASH, recordContractHash: `sha256:${"9".repeat(64)}` },
      {
        runCommand: async () => ({
          exitCode: 0,
          signal: null,
          stdout: "ok\n",
          stderr: "",
          truncated: false,
          error: false,
        }),
      },
    );
    expect(result.verdict).toBe("FAIL");
    expect(result.reason).toMatch(/contract hash/i);
  });

  it("fails when command exit code differs and base passes", async () => {
    const record = makeRecord();
    const calls = [];
    const result = await replayRecord(record, baseOpts(), {
      runCommand: async (_argv, opts) => {
        calls.push(opts.cwd);
        if (opts.cwd === "/work/head") {
          return { exitCode: 1, signal: null, stdout: "boom\n", stderr: "", truncated: false, error: false };
        }
        return { exitCode: 0, signal: null, stdout: "ok\n", stderr: "", truncated: false, error: false };
      },
    });
    expect(calls).toEqual(["/work/head", "/work/base"]);
    expect(result.verdict).toBe("FAIL");
    expect(result.observedExit).toBe(1);
    expect(result.mainComparison.ran).toBe(true);
    expect(result.mainComparison.exitCode).toBe(0);
    expect(result.reason).toMatch(/exit/i);
  });

  it("marks EXCUSED with explicit mainComparison when command fails on both head and main", async () => {
    const record = makeRecord();
    const calls = [];
    const result = await replayRecord(record, baseOpts(), {
      runCommand: async (_argv, opts) => {
        calls.push(opts.cwd);
        return { exitCode: 1, signal: null, stdout: "same failure\n", stderr: "", truncated: false, error: false };
      },
    });
    expect(calls).toEqual(["/work/head", "/work/base"]);
    expect(result.verdict).toBe("EXCUSED");
    expect(result.observedExit).toBe(1);
    expect(result.mainComparison).toMatchObject({
      ran: true,
      exitCode: 1,
      failedOnMain: true,
    });
    expect(result.reason).toMatch(/excused/i);
  });

  it("fails when exit code matches 0 but normalized stdout digest differs", async () => {
    const record = makeRecord({ expectStdout: "ok\n" });
    const result = await replayRecord(record, { ...baseOpts(), baseDir: undefined }, {
      runCommand: async () => ({
        exitCode: 0,
        signal: null,
        stdout: "different\n",
        stderr: "",
        truncated: false,
        error: false,
      }),
    });
    expect(result.verdict).toBe("FAIL");
    expect(result.reason).toMatch(/stdout/i);
  });

  it("fails cleanly on runner error or timeout", async () => {
    const record = makeRecord();
    const result = await replayRecord(record, { ...baseOpts(), baseDir: undefined }, {
      runCommand: async () => {
        throw new Error("timeout");
      },
    });
    expect(result.verdict).toBe("FAIL");
    expect(result.reason).toMatch(/error|timeout|failed/i);
  });
});

describe("sdlc proof replay CLI smoke test (real execution)", () => {
  it("replays a real fixture record and writes replay.json without leaking env", async () => {
    const dir = await mkdtemp(join(tmpdir(), "sdlc-replay-smoke-"));
    try {
      const headDir = join(dir, "head");
      const outDir = join(dir, "out");
      await mkdir(headDir, { recursive: true });
      const record = makeRecord({
        argv: ["node", "-e", "process.stdout.write('ok' + String.fromCharCode(10))"],
        expectStdout: "ok\n",
      });
      const recPath = join(dir, "REQ-PROOF-4.json");
      await writeFile(recPath, canonical(record));

      const output = [];
      const res = await proofCommand(
        [
          "replay",
          "--record",
          recPath,
          "--head-dir",
          headDir,
          "--out-dir",
          outDir,
          "--repo",
          REPO,
          "--head",
          HEAD,
          "--image",
          IMAGE,
          "--replay-url",
          `https://github.com/${REPO}/actions/runs/100/job/200#step:5:1`,
        ],
        {
          cwd: headDir,
          env: { PATH: process.env.PATH, GH_TOKEN: "super-secret-token" },
          json: true,
          stdout: (line) => output.push(line),
          stderr: (line) => output.push(line),
        },
        {
          loadAnchor: async () => ca.publicB64,
          runCommand: (argv, opts) =>
            directRunCommand(argv, {
              ...opts,
              env: { ...opts.env, PATH: `${opts.env.PATH}:${process.env.PATH}` },
            }),
          now: () => NOW + 1000,
        },
      );

      expect(res.exitCode).toBe(0);
      const written = JSON.parse(await readFile(join(outDir, "REQ-PROOF-4.replay.json"), "utf8"));
      expect(written.verdict).toBe("PASS");
      expect(written.recordId).toBe(recordId(record));
      expect(written.expectedExit).toBe(0);
      expect(written.observedExit).toBe(0);
      expect(written.runner.replayUrl).toBe(
        `https://github.com/${REPO}/actions/runs/100/job/200#step:5:1`,
      );
      expect(JSON.stringify(written)).not.toContain("super-secret-token");
      expect(output.join("\n")).not.toContain("super-secret-token");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("replayRecords writes one replay file per requirement and returns overall verdict", async () => {
    const dir = await mkdtemp(join(tmpdir(), "sdlc-replay-multi-"));
    try {
      const rec = makeRecord();
      const summary = await replayRecords(
        [rec],
        {
          anchor: ca.publicB64,
          at: NOW,
          repo: REPO,
          head: HEAD,
          image: IMAGE,
          headDir: dir,
          outDir: join(dir, "out"),
          timeoutMs: 10000,
          env: { PATH: process.env.PATH },
        },
        {
          runCommand: async () => ({
            exitCode: 0,
            signal: null,
            stdout: "ok\n",
            stderr: "",
            truncated: false,
            error: false,
          }),
        },
      );
      expect(summary.ok).toBe(true);
      expect(summary.results).toHaveLength(1);
      const saved = JSON.parse(
        await readFile(join(dir, "out", "REQ-PROOF-4.replay.json"), "utf8"),
      );
      expect(saved.verdict).toBe("PASS");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
