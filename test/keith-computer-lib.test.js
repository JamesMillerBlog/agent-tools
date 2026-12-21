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
  CHECKS,
} from "../bin/lib/keith-computer.mjs";
import {
  scanBotHome,
  injectClaudeCredential,
  CLAUDE_WRITE,
} from "../bin/lib/keith-host.mjs";
import { dockerRunArgs, keithMounts } from "../src/commands/recipe.js";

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
    expect(args).toContain("type=bind,source=/v/Vault/Projects/agentic-sdlc,target=/vault/agentic-sdlc,readonly,bind-recursive=readonly");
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
