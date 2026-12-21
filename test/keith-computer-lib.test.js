// keith-computer building blocks beyond the acceptance spec (JAM-358). Stubs only: no Docker,
// no network, no real credential (the "credential" below is an obvious fixture string).
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { validateComputer } from "../bin/container-computer.mjs";
import {
  profileFor,
  rollback,
  runChecks,
  evaluateProbe,
  CHECKS,
} from "../bin/lib/keith-computer.mjs";
import {
  scanBotHome,
  injectClaudeCredential,
  CLAUDE_WRITE,
  defaultExecute,
} from "../bin/lib/keith-host.mjs";
import { dockerRunArgs, keithMounts, restoreRuntimeSecrets } from "../src/commands/recipe.js";

const REPO = "JamesMillerBlog/agent-tools";
function inspectFor(profile, mounts = []) {
  return {
    Name: `/${profile.container}`,
    Id: "a".repeat(64),
    Config: {
      Labels: {
        "dev.sdlc.recipe": "mac-docker",
        "dev.sdlc.instance": profile.instance,
        "dev.sdlc.repo": REPO,
      },
      Env: ["SDLC_EGRESS=enforce"],
    },
    Mounts: mounts,
    HostConfig: {
      CapAdd: [
        "CHOWN", "DAC_OVERRIDE", "FOWNER", "KILL", "SETGID", "SETUID",
        "SYS_CHROOT", "SETPCAP", "NET_ADMIN",
      ],
      Tmpfs: { "/run/sdlc": "rw" },
      CapDrop: ["ALL"],
      SecurityOpt: ["no-new-privileges", "seccomp=/x.json"],
      PidsLimit: 1024,
      Memory: 4294967296,
      MemorySwap: 4294967296,
    },
    NetworkSettings: { Ports: { "22/tcp": [{ HostIp: "127.0.0.1", HostPort: "2222" }] } },
  };
}
const bind = (Destination, RW) => ({ Type: "bind", Source: "/x", Destination, RW });

describe("profiles keep the two computers apart", () => {
  it("derives distinct identity, ports and paths", () => {
    const s = profileFor("sdlc-computer", "/cfg");
    const k = profileFor("keith-computer", "/cfg");
    expect(s).toMatchObject({ container: "orca-mac-docker-computer", instance: "computer", transportPort: 17678, controlPort: 17679, statePath: "/cfg/sdlc/computer/state.json" });
    expect(k).toMatchObject({ container: "orca-mac-docker-keith-computer", instance: "keith-computer", transportPort: 17688, controlPort: 17689, statePath: "/cfg/sdlc/computers/keith-computer/state.json" });
    for (const f of ["container", "instance", "transportPort", "controlPort", "statePath", "receiptPath", "proofPath"])
      expect(k[f]).not.toBe(s[f]);
  });
  it("refuses an unknown name", () => {
    expect(() => profileFor("mystery")).toThrow(/^Unknown,/);
  });
});

describe("validateComputer is profile aware and never adopts across profiles", () => {
  const sdlc = profileFor("sdlc-computer");
  const keith = profileFor("keith-computer");
  const id = "a".repeat(64);
  it("accepts each computer under its own profile only", () => {
    expect(() => validateComputer(inspectFor(sdlc), id)).not.toThrow();
    expect(() => validateComputer(inspectFor(keith), id, keith)).not.toThrow();
    expect(() => validateComputer(inspectFor(keith), id)).toThrow("identity mismatch");
    expect(() => validateComputer(inspectFor(sdlc), id, keith)).toThrow("identity mismatch");
  });
  it("allows exactly the two approved binds for keith, none for sdlc", () => {
    const okMounts = [bind("/vault/agentic-sdlc", false), bind("/home/agent/bot-home", true)];
    expect(() => validateComputer(inspectFor(keith, okMounts), id, keith)).not.toThrow();
    expect(() => validateComputer(inspectFor(sdlc, okMounts), id)).toThrow("hardening mismatch");
    expect(() => validateComputer(inspectFor(keith, [bind("/vault/agentic-sdlc", true)]), id, keith)).toThrow("hardening mismatch");
    expect(() => validateComputer(inspectFor(keith, [bind("/other", false)]), id, keith)).toThrow("hardening mismatch");
  });
});

describe("recipe bind mounts are keith-only and opt-in", () => {
  it("adds none for any other instance or without both paths", () => {
    expect(keithMounts({ ORCA_VM_INSTANCE_ID: "computer", SDLC_KEITH_BOT_HOME: "/b", SDLC_KEITH_VAULT_ROOT: "/v" })).toEqual([]);
    expect(keithMounts({ ORCA_VM_INSTANCE_ID: "keith-computer", SDLC_KEITH_BOT_HOME: "/b" })).toEqual([]);
  });
  it("builds a recursive read-only vault bind and one writable bot-home bind", () => {
    const mounts = keithMounts({ ORCA_VM_INSTANCE_ID: "keith-computer", SDLC_KEITH_BOT_HOME: "/b/bot", SDLC_KEITH_VAULT_ROOT: "/v/Vault" });
    const args = dockerRunArgs({ name: "n", instance: "keith-computer", repo: REPO, image: "img", publicKey: "k", mounts });
    expect(args).toContain("type=bind,source=/v/Vault/Projects/agentic-sdlc,target=/vault/agentic-sdlc,readonly,bind-recursive=readonly,bind-propagation=rprivate");
    expect(args).toContain("type=bind,source=/b/bot,target=/home/agent/bot-home");
    expect(args.filter((a) => a === "--mount")).toHaveLength(2);
  });
  it("refuses unsafe paths and adds no --mount by default", () => {
    expect(() => keithMounts({ ORCA_VM_INSTANCE_ID: "keith-computer", SDLC_KEITH_BOT_HOME: "/b,x", SDLC_KEITH_VAULT_ROOT: "/v" })).toThrow();
    expect(() => keithMounts({ ORCA_VM_INSTANCE_ID: "keith-computer", SDLC_KEITH_BOT_HOME: "relative", SDLC_KEITH_VAULT_ROOT: "/v" })).toThrow();
    expect(dockerRunArgs({ name: "n", instance: "computer", repo: REPO, image: "i", publicKey: "k" })).not.toContain("--mount");
  });
});

describe("bot home credential scan reports a boolean only", () => {
  it("passes clean content and fails credential-shaped files and names", async () => {
    const dir = await mkdtemp(join(tmpdir(), "keith-scan-"));
    try {
      await mkdir(join(dir, "memory"));
      await writeFile(join(dir, "memory/notes.md"), "plain notes");
      expect(await scanBotHome(dir)).toBe(true);
      await writeFile(join(dir, "memory/x.md"), `token ${"gh" + "p_"}${"a".repeat(30)}`);
      expect(await scanBotHome(dir)).toBe(false);
      await rm(join(dir, "memory/x.md"));
      await writeFile(join(dir, ".env"), "A=1");
      expect(await scanBotHome(dir)).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("Claude credential injection helper (operator-run, stdin to tmpfs)", () => {
  const value = "fixture-credential-value-0000";
  it("passes the value only on stdin; never in argv, result or script", async () => {
    const execute = vi.fn(async () => "");
    const result = await injectClaudeCredential(value, { execute });
    const [cmd, argv, stdin] = execute.mock.calls[0];
    expect(cmd).toBe("docker");
    expect(stdin).toBe(value);
    expect(JSON.stringify([argv, result])).not.toContain(value);
    expect(argv).toEqual(expect.arrayContaining(["orca-mac-docker-keith-computer"]));
    expect(CLAUDE_WRITE).toMatch(/stat -f -c %T \/run\/sdlc.*tmpfs/);
    expect(CLAUDE_WRITE).toContain("chmod 0400");
    expect(CLAUDE_WRITE).toContain("chown 1001:1001");
    expect(result).toEqual({ injected: true, path: "/run/sdlc/claude-credential", mode: "0400", uid: 1001 });
  });
  it("refuses another container and empty or short input without running docker", async () => {
    const execute = vi.fn();
    await expect(injectClaudeCredential(value, { execute, container: "orca-mac-docker-computer" })).rejects.toThrow("Refusing");
    await expect(injectClaudeCredential("", { execute })).rejects.toThrow("empty or too short");
    await expect(injectClaudeCredential("short", { execute })).rejects.toThrow("empty or too short");
    expect(execute).not.toHaveBeenCalled();
  });
});

describe("keith-computer never holds the OpenCode/GLM key", () => {
  const input = { name: "keith-computer", botHome: "/b", vaultRoot: "/v", relayHost: "r.invalid", slackConnected: false };
  const obs = (entries) => ({
    uid: 1001, effectiveCaps: "0", boundingCaps: "0",
    appToken: { path: "/run/sdlc/token", exists: true, fsType: "tmpfs", mode: 0o600, uid: 1001, repo: REPO },
    forbiddenPaths: [], envNames: [], keyringAvailable: false, runSdlcEntries: entries,
  });
  it("probe fails CREDENTIAL_BOUNDARY on opencode-api-key or any unlisted /run/sdlc entry", () => {
    for (const bad of ["opencode-api-key", "something-else", ".secret.AbC123"]) {
      expect(evaluateProbe(input, obs(["token", bad]))).toMatchObject({ exitCode: 1, code: "CREDENTIAL_BOUNDARY" });
    }
    expect(evaluateProbe(input, { ...obs(["token"]), runSdlcEntries: undefined })).toMatchObject({ code: "CREDENTIAL_BOUNDARY" });
  });
  it("probe passes the credential section with only approved entries", () => {
    const r = evaluateProbe(input, obs(["token", "repo", "git-credential", "private-terms", "attest.key"]));
    expect(r.code).not.toBe("CREDENTIAL_BOUNDARY");
  });
  const recipeEnv = { HOME: "/h", ORCA_VM_INSTANCE_ID: "keith-computer" };
  it("restoreRuntimeSecrets for keith never calls security and never writes opencode-api-key", async () => {
    const writes = [];
    const calls = [];
    const processRunner = vi.fn(async (command, args, input) => {
      calls.push(command);
      if (command === "docker" && args[0] === "inspect")
        return JSON.stringify([{ Name: "/orca-mac-docker-keith-computer", Config: { Labels: { "dev.sdlc.recipe": "mac-docker", "dev.sdlc.instance": "keith-computer", "dev.sdlc.repo": REPO } } }]);
      if (args.includes("write-secret")) writes.push(args[args.indexOf("write-secret") + 1]);
      return "";
    });
    const fs = await import("node:fs/promises");
    const dir = await fs.mkdtemp(join(tmpdir(), "keith-restore-"));
    try {
      const statePath = join(dir, "sdlc/ssh/instances/orca-mac-docker-keith-computer.json");
      await fs.mkdir(join(dir, "sdlc/ssh/instances"), { recursive: true });
      await fs.writeFile(statePath, JSON.stringify({ id: "a".repeat(64), repo: REPO }));
      await restoreRuntimeSecrets("orca-mac-docker-keith-computer", REPO, { ...recipeEnv, XDG_CONFIG_HOME: dir }, { processRunner, loadDenylist: async () => {}, readTerms: async () => "terms" });
      expect(calls).not.toContain("/usr/bin/security");
      expect(writes).toEqual(["private-terms", "repo", "git-credential"]);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});

describe("checks run in paired Orca terminals", () => {
  const command = {
    check: "mail-inbox", environment: "keith-computer", correlationId: "cid-123",
    argv: ["docker", "exec", "--user", "agent", "container", "node", "/opt/sdlc-orca/keith-check-runner.mjs", "mail-inbox", "--correlation-id", "cid-123"],
  };
  function fixture({ missing = false, sendError = false, malformed = false, runnerExit = 0, processExit = 0 } = {}) {
    let prefix;
    const execute = vi.fn(async (file, args) => {
      if (args[0] === "terminal") {
        if (args[1] === "create") return JSON.stringify({ ok: true, result: { terminal: { handle: "term_fixture" } } });
        if (args[1] === "send") {
          if (sendError) throw new Error("send refused");
          prefix = args[args.indexOf("--text") + 1].match(/(\/tmp\/sdlc-check-[a-zA-Z0-9-]+)\.json/)[1];
        }
        return JSON.stringify({ ok: true });
      }
      if (args.includes("cat") && args.at(-1).endsWith(".exit")) {
        if (missing) throw new Error("not ready");
        return `${processExit}\n`;
      }
      if (args.includes("cat")) return malformed ? "not JSON" : JSON.stringify({ exitCode: runnerExit, assertions: { verified: true }, evidence: { fixture: true } });
      return "";
    });
    return { execute, prefix: () => prefix };
  }
  it("creates, sends and closes in explicit environment/worktree and parses per-run files", async () => {
    const f = fixture();
    const result = await defaultExecute({ execute: f.execute, cli: "orca-fixture" })(command);
    expect(f.execute.mock.calls[0]).toEqual(["orca-fixture", expect.arrayContaining(["terminal", "create", "--environment", "keith-computer", "--worktree", "path:/work/agent-tools", "--keep-open"])]);
    expect(f.execute.mock.calls.find(([, a]) => a[1] === "send")[1]).toEqual(expect.arrayContaining(["--environment", "keith-computer", "--terminal", "term_fixture", "--enter"]));
    expect(f.prefix()).toContain("cid-123");
    expect(result).toMatchObject({ exitCode: 0, assertions: { verified: true }, evidence: { fixture: true, runCorrelationId: "cid-123" } });
    expect(f.execute.mock.calls.find(([, a]) => a[1] === "close")[1]).toEqual(expect.arrayContaining(["--environment", "keith-computer", "--terminal", "term_fixture"]));
  });
  it("times out boundedly, reports FAIL reason and closes terminal", async () => {
    const f = fixture({ missing: true });
    const sleep = vi.fn(async () => {});
    const execute = defaultExecute({ execute: f.execute, attempts: 2, pollMs: 1, sleep, processRunner: async () => ({ code: 1, stdout: "" }) });
    const result = await runChecks({}, { execute, correlationId: () => "cid-123", now: () => "t" });
    expect(result.records[0]).toMatchObject({ status: "FAIL", correlationId: "cid-123", evidence: { reason: expect.stringContaining("timed out"), runCorrelationId: "cid-123" } });
    expect(f.execute.mock.calls.filter(([, a]) => a[1] === "close")).toHaveLength(CHECKS.length - 1);
    expect(f.execute.mock.calls.filter(([, a]) => a.includes("cat"))).toHaveLength(2 * (CHECKS.length - 1));
    expect(sleep).toHaveBeenCalledTimes(CHECKS.length - 1);
  });
  it.each([{ sendError: true }, { malformed: true }])("closes terminal on error %j", async (options) => {
    const f = fixture(options);
    const result = await defaultExecute({ execute: f.execute })(command);
    expect(result.assertions.verified).toBe(false);
    expect(f.execute.mock.calls.some(([, a]) => a[1] === "close")).toBe(true);
  });
  it.each([{ runnerExit: 1 }, { runnerExit: null }, { processExit: 7 }])("never converts nonzero runner/process exit to success %j", async (options) => {
    const f = fixture(options);
    expect((await defaultExecute({ execute: f.execute })(command)).exitCode).not.toBe(0);
  });
  it("does not invent Patricia reply correlation evidence", async () => {
    const f = fixture();
    const result = await defaultExecute({ execute: f.execute })({ ...command, check: "patricia-roundtrip" });
    expect(result.evidence.correlationId).toBeUndefined();
    expect(result.evidence.runCorrelationId).toBe("cid-123");
  });
  it("keeps explicit docker-exec fallback without silently falling back", async () => {
    const processRunner = vi.fn(async () => ({ code: 0, stdout: JSON.stringify({ exitCode: 0, assertions: { verified: true } }) }));
    const execute = vi.fn();
    const result = await defaultExecute({ dockerExec: true, processRunner, execute })(command);
    expect(result.exitCode).toBe(0);
    expect(processRunner).toHaveBeenCalledWith("docker", command.argv.slice(1));
    expect(execute).not.toHaveBeenCalled();
  });
});

describe("checks and rollback fail closed", () => {
  const deps = (execute) => ({ execute, correlationId: () => "cid", now: () => "t" });
  it("an executor that throws becomes a FAIL record with null exit, run continues", async () => {
    const execute = vi.fn(async () => {
      throw new Error("boom");
    });
    const out = await runChecks({ container: "c" }, deps(execute));
    expect(out.exitCode).toBe(1);
    expect(out.records).toHaveLength(CHECKS.length);
    expect(out.records.every((r) => r.status === "FAIL" && r.exitCode === null)).toBe(true);
  });
  it("PASS cannot be claimed by the executor via a status field", async () => {
    const execute = vi.fn(async () => ({ status: "PASS", exitCode: 1, assertions: { verified: true } }));
    const out = await runChecks({ container: "c" }, deps(execute));
    expect(out.records.every((r) => r.status === "FAIL")).toBe(true);
  });
  it("rollback never restores the Mac bot unless the container stop is confirmed", async () => {
    const calls = [];
    const execute = vi.fn(async (c) => {
      calls.push(c.step);
      return { exitCode: c.step === "confirm-stopped" ? 1 : 0 };
    });
    const out = await rollback({ stateId: "id" }, { execute }, { hostConfirmed: true });
    expect(out.exitCode).toBe(1);
    expect(out.code).toBe("ROLLBACK_STOP_FAILED");
    expect(calls).not.toContain("restore-mac-bot");
    expect(out.rollback.originalMacBotRestored).toBe(false);
  });
  it("dry run executes nothing, deletes nothing and orders restore after stop", async () => {
    const execute = vi.fn();
    const out = await rollback({}, { execute }, { hostConfirmed: true, dryRun: true });
    expect(execute).not.toHaveBeenCalled();
    expect(out.rollback).toMatchObject({ dryRun: true, deletes: [], restoreAfterStop: true, sdlcComputerUnchanged: true, preservedBotHome: true });
  });
  it("refuses from inside a container even when confirmed", async () => {
    const execute = vi.fn();
    const out = await rollback({}, { execute, insideContainer: true }, { hostConfirmed: true });
    expect(out).toMatchObject({ exitCode: 1, code: "HOST_CONFIRMATION_REQUIRED" });
    expect(execute).not.toHaveBeenCalled();
  });
});
