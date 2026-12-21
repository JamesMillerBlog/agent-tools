// @ts-check
import { describe, expect, it } from "vitest";
import {
  ALLOWED_REPLAY_ENV_KEYS,
  buildDockerReplayArgs,
  replayRecord,
  validateDockerReplayArgs,
} from "../src/lib/proof-replay-runner.js";
import { generateKeyPair, issueCert } from "../src/lib/attest.js";
import { evaluateResult, recorderKey, signRecord } from "../src/lib/proof-record.js";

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
      requirement: { id: "REQ-PROOF-4", text: "Trusted CI replays every check in isolation." },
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

describe("docker isolation args and validator", () => {
  it("builds exact hardened docker run argv with no secrets, no network, read-only mount, tmpfs, non-root, limits", () => {
    const args = buildDockerReplayArgs({
      image: IMAGE,
      sourceDir: "/work/pr-head",
      argv: ["node", "-e", "process.exit(0)"],
      containerName: "sdlc-replay-test-1",
      env: {
        PATH: "/usr/local/bin:/usr/bin:/bin",
        GH_TOKEN: "must-not-appear",
        GITHUB_TOKEN: "must-not-appear",
        LINEAR_READ_KEY: "must-not-appear",
        RANDOM_SECRET: "must-not-appear",
      },
    });
    expect(args.slice(0, 4)).toEqual(["run", "--rm", "--pull", "never"]);
    expect(args).toContain("--network");
    expect(args[args.indexOf("--network") + 1]).toBe("none");
    expect(args).toContain("--read-only");
    expect(args).toContain("--cap-drop");
    expect(args[args.indexOf("--cap-drop") + 1]).toBe("ALL");
    expect(args).toContain("--security-opt");
    expect(args[args.indexOf("--security-opt") + 1]).toBe("no-new-privileges");
    expect(args).toContain("--pids-limit");
    expect(args).toContain("--memory");
    expect(args).toContain("--user");
    expect(args[args.indexOf("--user") + 1]).toBe("1000:1000");
    expect(args).toContain("--tmpfs");
    expect(args).toContain("--workdir");
    expect(args[args.indexOf("--workdir") + 1]).toBe("/work/repo");
    expect(args).toContain("--mount");
    expect(args[args.indexOf("--mount") + 1]).toBe("type=bind,src=/work/pr-head,dst=/work/repo,readonly");
    expect(args).toContain("--name");
    expect(args[args.indexOf("--name") + 1]).toBe("sdlc-replay-test-1");
    expect(args).toContain(`ghcr.io/jamesmillerblog/agent-tools/sdlc@${IMAGE}`);

    const joined = args.join(" ");
    expect(joined).not.toContain("docker.sock");
    expect(joined).not.toContain("must-not-appear");
    expect(joined).not.toContain("GH_TOKEN");
    expect(joined).not.toContain("GITHUB_TOKEN");
    expect(joined).not.toContain("LINEAR_READ_KEY");
    expect(joined).not.toContain("RANDOM_SECRET");

    const envKeys = [];
    for (let i = 0; i < args.length; i++) {
      if (args[i] === "--env") envKeys.push(args[i + 1].split("=")[0]);
    }
    expect(envKeys.every((k) => ALLOWED_REPLAY_ENV_KEYS.includes(k))).toBe(true);
    expect(() => validateDockerReplayArgs(args)).not.toThrow();
  });

  it.each([
    ["--rm", "rm"],
    ["--pull", "pull"],
    ["--network", "network"],
    ["--read-only", "read-only"],
    ["--cap-drop", "cap-drop"],
    ["--security-opt", "security-opt"],
    ["--pids-limit", "pids-limit"],
    ["--memory", "memory"],
    ["--user", "user"],
    ["--tmpfs", "tmpfs"],
    ["--mount", "mount"],
    ["--workdir", "workdir"],
  ])("validateDockerReplayArgs refuses run when %s is missing", (flag) => {
    const args = buildDockerReplayArgs({
      image: IMAGE,
      sourceDir: "/work/pr-head",
      argv: ["node", "-e", "process.exit(0)"],
      containerName: "sdlc-replay-missing",
    });
    const idx = args.indexOf(flag);
    const stripped = [...args];
    if (["--rm", "--read-only"].includes(flag)) stripped.splice(idx, 1);
    else stripped.splice(idx, 2);
    expect(() => validateDockerReplayArgs(stripped)).toThrow();
  });

  it("refuses extra mounts, writable mounts, docker socket mounts, and non-allowlisted env", () => {
    const base = () =>
      buildDockerReplayArgs({
        image: IMAGE,
        sourceDir: "/work/pr-head",
        argv: ["node", "-e", "process.exit(0)"],
        containerName: "sdlc-replay-bad",
      });
    const withExtraMount = [...base()];
    withExtraMount.splice(4, 0, "--mount", "type=bind,src=/etc,dst=/host-etc,readonly");
    expect(() => validateDockerReplayArgs(withExtraMount)).toThrow(/mount/i);

    const withSocket = [...base()];
    const mIdx = withSocket.indexOf("--mount");
    withSocket[mIdx + 1] = "type=bind,src=/var/run/docker.sock,dst=/var/run/docker.sock,readonly";
    expect(() => validateDockerReplayArgs(withSocket)).toThrow(/docker\.sock|mount/i);

    const writable = [...base()];
    writable[writable.indexOf("--mount") + 1] = "type=bind,src=/work/pr-head,dst=/work/repo";
    expect(() => validateDockerReplayArgs(writable)).toThrow(/readonly/i);

    const badEnv = [...base()];
    badEnv.splice(4, 0, "--env", "GH_TOKEN=secret");
    expect(() => validateDockerReplayArgs(badEnv)).toThrow(/env/i);
  });
});

describe("replayRecord uses docker isolation by default", () => {
  it("invokes injected dockerRunner with hardened argv and rejects host-path read outside mount", async () => {
    const record = makeRecord([
      "node",
      "-e",
      "require('fs').readFileSync(String.fromCharCode(47)+'etc'+String.fromCharCode(47)+'passwd')",
    ]);
    const calls = [];
    const res = await replayRecord(
      record,
      {
        anchor: ca.publicB64,
        at: NOW,
        repo: REPO,
        head: HEAD,
        image: IMAGE,
        headDir: "/work/pr-head",
        env: { GH_TOKEN: "secret-should-not-leak", PATH: "/usr/bin:/bin" },
      },
      {
        dockerRunner: async (args, opts) => {
          calls.push({ args, opts });
          // Simulate isolated container lacking host file outside mount
          return { exitCode: 1, signal: null, stdout: "", stderr: "No such file", truncated: false, error: false };
        },
      },
    );
    expect(calls).toHaveLength(1);
    expect(calls[0].args.slice(0, 4)).toEqual(["run", "--rm", "--pull", "never"]);
    expect(calls[0].args).toContain("type=bind,src=/work/pr-head,dst=/work/repo,readonly");
    expect(calls[0].args.join(" ")).not.toContain("secret-should-not-leak");
    expect(res.verdict).toBe("FAIL");
  });

  it("enforces timeout with docker kill on the container name", async () => {
    const record = makeRecord();
    const killed = [];
    const res = await replayRecord(
      record,
      {
        anchor: ca.publicB64,
        at: NOW,
        repo: REPO,
        head: HEAD,
        image: IMAGE,
        headDir: "/work/pr-head",
        timeoutMs: 50,
      },
      {
        dockerRunner: async (args) => {
          const name = args[args.indexOf("--name") + 1];
          killed.push({ started: name });
          return { exitCode: 137, signal: "SIGKILL", stdout: "", stderr: "", truncated: true, error: true, timedOut: true };
        },
        dockerKill: async (name) => {
          killed.push({ killed: name });
        },
      },
    );
    expect(res.verdict).toBe("FAIL");
    expect(res.reason).toMatch(/timeout|error/i);
    expect(killed.some((k) => k.killed && k.killed === killed[0].started)).toBe(true);
  });
});
