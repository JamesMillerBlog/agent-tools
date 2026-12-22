// @ts-check
import { describe, expect, it } from "vitest";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { generateKeyPair, issueCert } from "../src/lib/attest.js";
import {
  evaluateResult,
  recorderKey,
  signRecord,
  validArgv,
} from "../src/lib/proof-record.js";
import {
  buildDockerReplayArgs,
  defaultDockerRunner,
  replayRecord,
} from "../src/lib/proof-replay-runner.js";

const NOW = 1800000000000;
const REPO = "JamesMillerBlog/agent-tools";
const HEAD = "a".repeat(40);
const IMAGE = `sha256:${"c".repeat(64)}`;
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

function makeRecord(argv = ["node", "-e", "process.stdout.write('ok' + String.fromCharCode(10))"]) {
  return signRecord(
    {
      v: 1,
      requirement: { id: "REQ-RPL-1", text: "Default docker runner executes built docker run args." },
      claim: "Fixture check exits 0",
      repo: REPO,
      head: HEAD,
      image: IMAGE,
      createdAt: NOW,
      command: { argv, cwd: "." },
      result: evaluateResult({ exitCode: 0, stdout: "ok\n", stderr: "", signal: null }),
      cert,
    },
    key,
  );
}

describe("JAM-359 defaultDockerRunner without mocked runCmd", () => {
  it("executes hardened docker run args via fake docker on PATH (REQ-RPL-1)", async () => {
    const dir = await mkdtemp(join(tmpdir(), "sdlc-dk-test-"));
    const origPath = process.env.PATH;
    try {
      const binDir = join(dir, "bin");
      const srcDir = join(dir, "src");
      const logPath = join(dir, "calls.log");
      await mkdir(binDir);
      await mkdir(srcDir);
      const fakeDocker = join(binDir, "docker");
      await writeFile(
        fakeDocker,
        `#!/bin/sh\nprintf '%s\\n' "$@" >> "${logPath}"\nprintf 'ok\\n'\nexit 0\n`,
      );
      await chmod(fakeDocker, 0o755);
      process.env.PATH = `${binDir}${delimiter}${origPath ?? ""}`;

      const args = buildDockerReplayArgs({
        image: IMAGE,
        sourceDir: srcDir,
        argv: ["node", "-e", "process.exit(0)"],
        containerName: "sdlc-replay-fake-1",
      });
      const res = await defaultDockerRunner(args, {
        cwd: dir,
        timeoutMs: 10000,
        dockerRemove: async () => {},
      });

      expect(res.error).toBe(false);
      expect(res.exitCode).toBe(0);
      expect(res.stdout).toBe("ok\n");
      const calls = await readFile(logPath, "utf8");
      expect(calls).toContain("--workdir\n/work/repo\n");
      expect(calls).toContain("--network\nnone\n");
      expect(calls).toContain("--tmpfs\n/tmp:rw,nosuid,nodev,size=128m,mode=1777\n");
      expect(calls).toContain("--pull\nnever\n");
    } finally {
      process.env.PATH = origPath;
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("preserves non-timeout runner error reason in replayRecord failure message", async () => {
    const record = makeRecord();
    const res = await replayRecord(
      record,
      {
        anchor: ca.publicB64,
        at: NOW,
        repo: REPO,
        head: HEAD,
        image: IMAGE,
        headDir: "/work/pr-head",
        timeoutMs: 5000,
      },
      {
        dockerRunner: async () => {
          throw new Error("proof command invalid");
        },
        dockerRemove: async () => {},
      },
    );

    expect(res.verdict).toBe("FAIL");
    expect(res.reason).toContain("proof command invalid");
    expect(res.reason).not.toBe("replay execution error or timeout");
  });

  it("redacts token-like substrings and limits non-timeout error reason to one bounded line", async () => {
    const record = makeRecord();
    const res = await replayRecord(
      record,
      {
        anchor: ca.publicB64,
        at: NOW,
        repo: REPO,
        head: HEAD,
        image: IMAGE,
        headDir: "/work/pr-head",
        timeoutMs: 5000,
      },
      {
        dockerRunner: async () => {
          throw new Error("docker failed ghp_1234567890abcdef\nsecond line secret content");
        },
        dockerRemove: async () => {},
      },
    );

    expect(res.verdict).toBe("FAIL");
    expect(res.reason).toContain("docker failed");
    expect(res.reason).not.toContain("ghp_1234567890abcdef");
    expect(res.reason).not.toContain("second line secret content");
  });

  it("keeps validArgv unchanged for recorded commands (REQ-RPL-2)", () => {
    expect(validArgv(["node", "-e", "process.exit(0)"])).toBe(true);
    expect(validArgv(["/bin/sh", "-c", "x"])).toBe(false);
    expect(validArgv(["node", "/etc/passwd"])).toBe(false);
    expect(validArgv(["node", "../x"])).toBe(false);
    expect(validArgv(["-e", "x"])).toBe(false);
    expect(validArgv(["node", "a/../b"])).toBe(false);
  });
});
