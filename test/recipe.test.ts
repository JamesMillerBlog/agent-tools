import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  containerName,
  dockerRunArgs,
  repository,
  run,
  SECRET_WRITE,
  updateKnownHosts,
} from "../src/commands/recipe.ts";
import { runCli } from "../src/cli.ts";
import { dig } from "../src/lib/json.ts";

function implementation<A extends unknown[], R>(mock: { getMockImplementation(): ((...args: A) => R) | undefined }): (...args: A) => R {
  const original = mock.getMockImplementation();
  if (!original) throw new Error("mock has no implementation");
  return original;
}

const ID = "a".repeat(64);
const KEY = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAItest";
const homes: string[] = [];
afterEach(async () => {
  for (const home of homes.splice(0))
    await rm(home, { recursive: true, force: true });
});

async function fixture(publicClone = true) {
  const home = await mkdtemp(join(tmpdir(), "sdlc-recipe-"));
  homes.push(home);
  await mkdir(join(home, ".config/sdlc/ssh"), { recursive: true });
  await mkdir(join(home, ".ssh"), { recursive: true });
  await writeFile(
    join(home, ".config/sdlc/ssh/id_ed25519"),
    "test fixture only",
  );
  await writeFile(
    join(home, ".ssh/known_hosts"),
    "unrelated.example ssh-ed25519 UNRELATED\n",
  );
  const env = {
    HOME: home,
    ORCA_VM_INSTANCE_ID: "test-123",
    SDLC_IMAGE: "sdlc-local",
    SDLC_REPO: "JamesMillerBlog/blog",
    ...(publicClone ? { SDLC_PUBLIC_CLONE: "1" } : {}),
  };
  let exists = false;
  const mounts: { Type: string; Destination: string }[] = [];
  const info = () => ({
    Id: ID,
    Name: "/orca-mac-docker-test-123",
    Config: {
      Labels: {
        "dev.sdlc.recipe": "mac-docker",
        "dev.sdlc.instance": "test-123",
        "dev.sdlc.repo": "JamesMillerBlog/blog",
      },
    },
    Mounts: mounts,
    HostConfig: { Tmpfs: { "/run/sdlc": "rw,noexec,nosuid,size=1m,mode=0700" } },
    NetworkSettings: {
      Ports: { "22/tcp": [{ HostIp: "127.0.0.1", HostPort: "49152" }] },
    },
  });
  const processRunner = vi.fn(async (command: string, args: string[], _input?: string) => {
    if (command === "ssh-keygen") return `${KEY} machine-comment`;
    if (command === "/usr/bin/security") return "OPENCODE_SENTINEL";
    if (args[0] === "image") return '["/usr/local/bin/sdlc-entrypoint"]';
    if (args[0] === "run") {
      exists = true;
      return ID;
    }
    if (args[0] === "inspect") return JSON.stringify([info()]);
    if (args[0] === "ps") return exists ? ID : "";
    if (args[0] === "rm") {
      exists = false;
      return ID;
    }
    if (args.includes("/etc/ssh/ssh_host_ed25519_key.pub"))
      return `${KEY} container-comment`;
    return "";
  });
  const mint = vi.fn(async (_repo: string, _options: { env: Record<string, string | undefined> }) => ({
    token: "TOKEN_SENTINEL",
    token_expires_at: "2099-01-01T00:00:00Z",
    repo: env.SDLC_REPO,
  }));
  return {
    home,
    env,
    info,
    processRunner,
    dependencies: {
      processRunner,
      mint,
      platform: "darwin",
      delay: async () => {},
    },
    mint,
  };
}

const context = (f: Awaited<ReturnType<typeof fixture>>) => ({ env: f.env, stdout: vi.fn(), stderr: vi.fn() });

describe("REQ-CONT-02 / REQ-CONT-04 no host mounts", () => {
  it("builds exact isolated docker argv, no volume flags or secrets", () => {
    const args = dockerRunArgs({
      name: "orca-mac-docker-a",
      instance: "a",
      repo: "o/r",
      image: "sdlc-local",
      publicKey: KEY,
    });
    expect(args).not.toEqual(
      expect.arrayContaining(["-v", "--volume", "--mount"]),
    );
    expect(args.some((arg) => /^(-v|--volume|--mount)(=|$)/.test(arg))).toBe(
      false,
    );
    expect(args).toContain("127.0.0.1::22");
    expect(args).toContain("/run/sdlc:rw,noexec,nosuid,size=1m,mode=0700");
    expect(args.filter((arg) => arg === "-e")).toHaveLength(1);
    expect(args).toContain(`ORCA_SSH_PUBLIC_KEY=${KEY}`);
  });

  it("clones inside container as agent and never mints or reads credentials in public proof", async () => {
    const f = await fixture();
    const c = context(f);
    const result = await run(["create", "mac-docker"], c, f.dependencies);
    expect(result.exitCode).toBe(0);
    expect(f.mint).not.toHaveBeenCalled();
    expect(
      f.processRunner.mock.calls.some(
        ([command]) => command === "/usr/bin/security",
      ),
    ).toBe(false);
    expect(
      f.processRunner.mock.calls.some(
        ([, args]) =>
          args.includes("clone") &&
          args.includes("/work/blog") &&
          args.includes("agent"),
      ),
    ).toBe(true);
    expect(dig(result.data, "connection")).toEqual({
      type: "ssh",
      projectRoot: "/work/blog",
      target: {
        label: "mac-docker-test-123",
        host: "127.0.0.1",
        port: 49152,
        username: "agent",
        identityFile: join(f.home, ".config/sdlc/ssh/id_ed25519"),
        identitiesOnly: true,
      },
    });
    expect(dig(result.data, "schemaVersion")).toBe(1);
    expect(result.data).not.toHaveProperty("pairingCode");
    expect(result.data).not.toHaveProperty("checkoutMode");
    expect(dig(result.data, "connection", "target")).not.toHaveProperty(
      "relayGracePeriodSeconds",
    );
    expect(JSON.parse(c.stdout.mock.calls[0]?.[0] ?? '')).toEqual(result.data);
  });

  it("rejects private repo in public proof mode before invoking host services", async () => {
    const f = await fixture();
    f.env.SDLC_REPO = "JamesMillerBlog/agent-tools";
    expect(
      (await run(["create", "mac-docker"], context(f), f.dependencies))
        .exitCode,
    ).toBe(2);
    expect(f.processRunner).not.toHaveBeenCalled();
    expect(f.mint).not.toHaveBeenCalled();
  });

  it("rejects unsafe instances and credential-bearing repo URLs", () => {
    for (const value of ["", "../a", "a b", "a;rm"])
      expect(() => containerName(value)).toThrow();
    for (const value of [
      "https://secret@github.com/o/r",
      "file:///repo",
      "o/..",
      "o/r?token=x",
    ])
      expect(() => repository(value)).toThrow();
    expect(repository("https://github.com/JamesMillerBlog/blog.git")).toBe(
      "JamesMillerBlog/blog",
    );
  });
});

describe("REQ-CONT-01 SSH lifecycle and credentials", () => {
  it("serializes concurrent host-key additions/removals without losing unrelated entries", async () => {
    const f = await fixture();
    const path = join(f.home, ".ssh/known_hosts");
    await Promise.all(Array.from({ length: 12 }, (_, n) =>
      updateKnownHosts(path, `[127.0.0.1]:${50000 + n}`, KEY)));
    let text = await readFile(path, "utf8");
    for (let n = 0; n < 12; n++) expect(text).toContain(`[127.0.0.1]:${50000 + n} ${KEY}`);
    await Promise.all(Array.from({ length: 12 }, (_, n) =>
      updateKnownHosts(path, `[127.0.0.1]:${50000 + n}`, n % 2 ? "ssh-ed25519 REPLACEMENT" : KEY, n % 2 === 0)));
    text = await readFile(path, "utf8");
    expect(text).toContain("unrelated.example ssh-ed25519 UNRELATED");
    for (let n = 0; n < 12; n++) {
      if (n % 2) expect(text).toContain(`[127.0.0.1]:${50000 + n} ssh-ed25519 REPLACEMENT`);
      else expect(text).not.toContain(`[127.0.0.1]:${50000 + n}`);
    }
    expect(text.trim().split("\n")).toHaveLength(7);
    await expect(readFile(`${path}.sdlc-lock`)).rejects.toMatchObject({ code: "ENOENT" });
  });
  it("delivers secrets only over exec stdin with atomic tmpfs writes", async () => {
    const f = await fixture(false);
    const c = context(f);
    const result = await run(["create", "mac-docker"], c, f.dependencies);
    expect(result.exitCode).toBe(0);
    expect(f.mint).toHaveBeenCalledWith("JamesMillerBlog/blog", { env: f.env });
    const secretCalls = f.processRunner.mock.calls.filter(
      ([, , input]) =>
        input === "TOKEN_SENTINEL" || input === "OPENCODE_SENTINEL",
    );
    expect(secretCalls).toHaveLength(2);
    for (const [command, args] of secretCalls) {
      expect(command).toBe("docker");
      expect(args).toEqual(
        expect.arrayContaining(["exec", "-i", ID, "sh", "-c", SECRET_WRITE]),
      );
    }
    expect(SECRET_WRITE).toContain("mktemp /run/sdlc/");
    expect(SECRET_WRITE).toContain("mv -f");
    expect(SECRET_WRITE).toContain("chmod 600");
    const publicOutputs = JSON.stringify([
      result,
      c.stdout.mock.calls,
      c.stderr.mock.calls,
      f.processRunner.mock.calls.map(([command, args]) => [command, args]),
    ]);
    expect(publicOutputs).not.toContain("TOKEN_SENTINEL");
    expect(publicOutputs).not.toContain("OPENCODE_SENTINEL");
    const state = await readFile(
      join(f.home, ".config/sdlc/ssh/instances/orca-mac-docker-test-123.json"),
      "utf8",
    );
    expect(state).not.toContain("SENTINEL");
  });

  it("records trusted host key, preserves unrelated entries, destroys exact ID idempotently", async () => {
    const f = await fixture();
    const c = context(f);
    expect(
      (await run(["create", "mac-docker"], c, f.dependencies)).exitCode,
    ).toBe(0);
    let hosts = await readFile(join(f.home, ".ssh/known_hosts"), "utf8");
    expect(hosts).toContain(`[127.0.0.1]:49152 ${KEY}`);
    expect(hosts).toContain("unrelated.example");
    expect(
      (await run(["destroy", "mac-docker"], c, f.dependencies)).exitCode,
    ).toBe(0);
    expect(f.processRunner).toHaveBeenCalledWith("docker", ["rm", "-f", ID]);
    hosts = await readFile(join(f.home, ".ssh/known_hosts"), "utf8");
    expect(hosts).toContain("unrelated.example");
    expect(hosts).not.toContain("[127.0.0.1]:49152");
    expect(
      (await run(["destroy", "mac-docker"], c, f.dependencies)).exitCode,
    ).toBe(0);
  });

  it("preserves replacement endpoint key when destroying old instance", async () => {
    const f = await fixture();
    await run(["create", "mac-docker"], context(f), f.dependencies);
    await writeFile(
      join(f.home, ".ssh/known_hosts"),
      "[127.0.0.1]:49152 ssh-ed25519 REPLACEMENT\n",
    );
    await run(["destroy", "mac-docker"], context(f), f.dependencies);
    expect(await readFile(join(f.home, ".ssh/known_hosts"), "utf8")).toContain(
      "REPLACEMENT",
    );
  });

  it("cleans up failed clone and never exposes secret-bearing errors", async () => {
    const f = await fixture(false);
    const original = implementation(f.processRunner);
    f.processRunner.mockImplementation(async (command: string, args: string[], input?: string) => {
      if (args.includes("clone")) throw new Error("TOKEN_SENTINEL");
      return original(command, args, input);
    });
    const result = await run(
      ["create", "mac-docker"],
      context(f),
      f.dependencies,
    );
    expect(result.exitCode).toBe(1);
    expect(JSON.stringify(result)).not.toContain("TOKEN_SENTINEL");
    expect(f.processRunner).toHaveBeenCalledWith("docker", ["rm", "-f", ID]);
    expect(
      await readFile(join(f.home, ".ssh/known_hosts"), "utf8"),
    ).not.toContain("[127.0.0.1]");
  });

  it("refresh re-mints same repo and atomically replaces token", async () => {
    const f = await fixture();
    await run(["create", "mac-docker"], context(f), f.dependencies);
    const result = await run(
      ["refresh-token", "orca-mac-docker-test-123"],
      context(f),
      f.dependencies,
    );
    expect(result.exitCode).toBe(0);
    expect(dig(result.data, "token_expires_at")).toBe("2099-01-01T00:00:00Z");
    expect(JSON.stringify(result)).not.toContain("TOKEN_SENTINEL");
    expect(f.processRunner).toHaveBeenCalledWith(
      "docker",
      ["exec", "-i", ID, "sh", "-c", SECRET_WRITE, "write-secret", "token"],
      "TOKEN_SENTINEL",
    );
  });

  it("failed mint during refresh never writes or truncates existing token", async () => {
    const f = await fixture();
    await run(["create", "mac-docker"], context(f), f.dependencies);
    f.processRunner.mockClear();
    f.mint.mockRejectedValue(new Error("TOKEN_SENTINEL"));
    expect(
      (
        await run(
          ["refresh-token", "orca-mac-docker-test-123"],
          context(f),
          f.dependencies,
        )
      ).exitCode,
    ).toBe(1);
    expect(
      f.processRunner.mock.calls.some(([, args]) =>
        args.includes(SECRET_WRITE),
      ),
    ).toBe(false);
  });

  it.each(["docker", "image", "run", "ssh"])("fails safely when %s unavailable", async (stage) => {
    const f = await fixture();
    const original = implementation(f.processRunner);
    f.processRunner.mockImplementation(async (command: string, args: string[], input?: string) => {
      if ((stage === "docker" && args[0] === "info") ||
          args[0] === stage || (stage === "ssh" && command === "ssh")) {
        throw new Error("secret-bearing failure");
      }
      return original(command, args, input);
    });
    const result = await run(["create", "mac-docker"], context(f), f.dependencies);
    expect(result.exitCode).toBe(1);
    expect(JSON.stringify(result)).not.toContain("secret-bearing");
    if (stage === "ssh") expect(f.processRunner).toHaveBeenCalledWith("docker", ["rm", "-f", ID]);
  });

  it("rejects unexpected host bind mount and cleans container", async () => {
    const f = await fixture();
    const original = implementation(f.processRunner);
    f.processRunner.mockImplementation(async (command: string, args: string[], input?: string) => {
      if (args[0] === "inspect") {
        const info = f.info();
        info.Mounts.push({ Type: "bind", Destination: "/host" });
        return JSON.stringify([info]);
      }
      return original(command, args, input);
    });
    const result = await run(["create", "mac-docker"], context(f), f.dependencies);
    expect(result.errors[0]).toContain("zero host bind mounts");
    expect(f.processRunner).toHaveBeenCalledWith("docker", ["rm", "-f", ID]);
  });

  it("duplicate create does not delete existing instance", async () => {
    const f = await fixture();
    await run(["create", "mac-docker"], context(f), f.dependencies);
    f.processRunner.mockClear();
    const original = implementation(f.processRunner);
    f.processRunner.mockImplementation(async (command: string, args: string[], input?: string) => {
      if (args[0] === "run") throw new Error("name already in use");
      return original(command, args, input);
    });
    expect((await run(["create", "mac-docker"], context(f), f.dependencies)).exitCode).toBe(1);
    expect(f.processRunner.mock.calls.some(([, args]) => args[0] === "rm")).toBe(false);
  });

  it("refuses changed ownership during destroy", async () => {
    const f = await fixture();
    await run(["create", "mac-docker"], context(f), f.dependencies);
    f.processRunner.mockClear();
    const original = implementation(f.processRunner);
    f.processRunner.mockImplementation(async (command: string, args: string[], input?: string) => {
      if (args[0] === "inspect") {
        const info = f.info();
        info.Config.Labels["dev.sdlc.instance"] = "someone-else";
        return JSON.stringify([info]);
      }
      return original(command, args, input);
    });
    expect((await run(["destroy", "mac-docker"], context(f), f.dependencies)).exitCode).toBe(1);
    expect(f.processRunner.mock.calls.some(([, args]) => args[0] === "rm")).toBe(false);
  });

  it.each([
    [],
    ["create"],
    ["create", "wrong"],
    ["destroy", "mac-docker", "--oops"],
    ["refresh-token", "arbitrary"],
  ])("rejects invalid usage %j", async (...args) => {
    const f = await fixture();
    expect((await run(args, context(f), f.dependencies)).exitCode).toBe(2);
  });

  it("REQ-SDLC-07 default router dynamically loads recipe handler", async () => {
    let output = "";
    const code = await runCli(["recipe", "invalid", "mac-docker", "--json"], {
      stdout: (text) => { output += text; }, stderr: () => {},
    });
    expect(code).toBe(2);
    expect(JSON.parse(output)).toMatchObject({ ok: false, command: "recipe", data: null });
    expect(JSON.parse(output).errors[0]).toContain("Usage: sdlc recipe");
    expect(output.trim().split("\n")).toHaveLength(1);
  });

  it("REQ-SDLC-07 registers actual handler with router JSON envelope", async () => {
    const f = await fixture();
    let stdout = "";
    const code = await runCli(["recipe", "create", "mac-docker", "--json"], {
      env: f.env,
      stdout: (text) => {
        stdout += text;
      },
      stderr: () => {},
      loadCommand: async () => ({
        run: (args, c) => run(args, c, f.dependencies),
      }),
    });
    expect(code).toBe(0);
    const result = JSON.parse(stdout);
    expect(result).toMatchObject({
      ok: true,
      command: "recipe",
      errors: [],
      data: { schemaVersion: 1 },
    });
    expect(stdout.trim().split("\n")).toHaveLength(1);
  });
});
