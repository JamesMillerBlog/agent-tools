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
} from "../src/commands/recipe.js";
import { runCli } from "../src/cli.js";
import { generateKeyPair } from "../src/lib/attest.js";

const ID = "a".repeat(64);
const KEY = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAItest";
const homes = [];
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
  await writeFile(join(home, ".config/sdlc/private-terms"), "FAKE_DENYLIST_SENTINEL\n", { mode: 0o600 });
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
  });
  // Throwaway CA and container keys, generated per fixture; no real key material.
  const ca = generateKeyPair();
  const containerKey = generateKeyPair();
  const certState = { cert: "" };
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
  const mint = vi.fn(async () => ({
    token: "TOKEN_SENTINEL",
    token_expires_at: "2099-01-01T00:00:00Z",
    repo: env.SDLC_REPO,
  }));
  const spawnWatcher = vi.fn();
  return {
    home,
    env,
    ca,
    certState,
    info,
    processRunner,
    spawnWatcher,
    dependencies: {
      processRunner,
      spawnWatcher,
      mint,
      platform: "darwin",
      delay: async () => {},
    },
    mint,
  };
}

const context = (f) => ({ env: f.env, stdout: vi.fn(), stderr: vi.fn() });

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
    expect(args.filter((arg) => arg === "-e")).toHaveLength(3);
    expect(args).toContain("SDLC_PRIVATE_TERMS=/run/sdlc/private-terms");
    expect(args).toContain(`ORCA_SSH_PUBLIC_KEY=${KEY}`);
    expect(args).toContain("SDLC_EGRESS=enforce");
    expect(args.join(" ")).toMatch(/--cap-drop ALL --cap-add CHOWN/);
    expect(args).toContain("no-new-privileges");
    expect(args.some((arg) => /^seccomp=.*seccomp-default\.json$/.test(arg))).toBe(true);
    expect(args).not.toContain("--privileged");
    expect(args).toEqual(expect.arrayContaining(["--pids-limit", "--memory"]));
    expect(args.join(" ")).not.toMatch(/cap-add (ALL|SYS_ADMIN|NET_RAW|SYS_PTRACE)/);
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
    expect(result.data.connection).toEqual({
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
    expect(result.data.schemaVersion).toBe(1);
    expect(result.data).not.toHaveProperty("pairingCode");
    expect(result.data).not.toHaveProperty("checkoutMode");
    expect(result.data.connection.target).not.toHaveProperty(
      "relayGracePeriodSeconds",
    );
    expect(JSON.parse(c.stdout.mock.calls[0][0])).toEqual(result.data);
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
    expect(f.processRunner).toHaveBeenCalledWith("docker",
      ["exec", "-i", ID, "sh", "-c", SECRET_WRITE, "write-secret", "private-terms"],
      "FAKE_DENYLIST_SENTINEL\n");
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
    expect(publicOutputs).not.toContain("FAKE_DENYLIST_SENTINEL");
    expect(publicOutputs).not.toContain("TOKEN_SENTINEL");
    expect(publicOutputs).not.toContain("OPENCODE_SENTINEL");
    const state = await readFile(
      join(f.home, ".config/sdlc/ssh/instances/orca-mac-docker-test-123.json"),
      "utf8",
    );
    expect(state).not.toContain("SENTINEL");
  });

  it("refuses missing host denylist before minting or creating a container", async () => {
    const f = await fixture(false);
    await rm(join(f.home, ".config/sdlc/private-terms"));
    const result = await run(["create", "mac-docker"], context(f), f.dependencies);
    expect(result.exitCode).toBe(1);
    expect(f.mint).not.toHaveBeenCalled();
    expect(f.processRunner.mock.calls.some(([, args]) => args[0] === "run")).toBe(false);
  });

  it("honors an explicit host denylist path without exposing it", async () => {
    const f = await fixture(false);
    f.env.SDLC_PRIVATE_TERMS = join(f.home, "override-terms");
    await writeFile(f.env.SDLC_PRIVATE_TERMS, "OVERRIDE_FAKE_TERM\n", { mode: 0o600 });
    expect((await run(["create", "mac-docker"], context(f), f.dependencies)).exitCode).toBe(0);
    expect(f.processRunner).toHaveBeenCalledWith("docker",
      ["exec", "-i", ID, "sh", "-c", SECRET_WRITE, "write-secret", "private-terms"], "OVERRIDE_FAKE_TERM\n");
  });

  it("cleans up when denylist delivery fails without printing its contents", async () => {
    const f = await fixture(false);
    const original = f.processRunner.getMockImplementation();
    f.processRunner.mockImplementation(async (command, args, input) => {
      if (args.includes("write-secret") && args.includes("private-terms")) throw new Error(input);
      return original(command, args, input);
    });
    const result = await run(["create", "mac-docker"], context(f), f.dependencies);
    expect(result.exitCode).toBe(1);
    expect(JSON.stringify(result)).not.toContain("FAKE_DENYLIST_SENTINEL");
    expect(f.processRunner).toHaveBeenCalledWith("docker", ["rm", "-f", ID]);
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
    const original = f.processRunner.getMockImplementation();
    f.processRunner.mockImplementation(async (command, args) => {
      if (args.includes("clone")) throw new Error("TOKEN_SENTINEL");
      return original(command, args);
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
    expect(result.data.token_expires_at).toBe("2099-01-01T00:00:00Z");
    expect(JSON.stringify(result)).not.toContain("TOKEN_SENTINEL");
    expect(f.processRunner).toHaveBeenCalledWith(
      "docker",
      ["exec", "-i", ID, "sh", "-c", SECRET_WRITE, "write-secret", "token"],
      "TOKEN_SENTINEL",
    );
  });

  it("explicit refresh-token also renews the attestation cert for the same key", async () => {
    const f = await fixture(false);
    await run(["create", "mac-docker"], context(f), f.dependencies);
    const before = JSON.parse(f.certState.cert);
    f.processRunner.mockClear();
    const result = await run(
      ["refresh-token", "orca-mac-docker-test-123"],
      context(f),
      { ...f.dependencies, certNow: () => Date.now() + 3600_000 },
    );
    expect(result.exitCode).toBe(0);
    expect(result.data.attestation.renewed).toBe(true);
    const after = JSON.parse(f.certState.cert);
    expect(after.pub).toBe(before.pub);
    expect(after.exp).toBeGreaterThan(before.exp);
    expect(
      f.processRunner.mock.calls.some(([, args]) => args.includes("node")),
    ).toBe(false);
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE|TOKEN_SENTINEL/);
    expect(
      f.processRunner.mock.calls.every(
        ([, args]) => !JSON.stringify(args).includes("PRIVATE"),
      ),
    ).toBe(true);
  });

  it("failed renewal exits non-zero but the token refresh already happened", async () => {
    const f = await fixture(false);
    await run(["create", "mac-docker"], context(f), f.dependencies);
    const old = f.certState.cert;
    f.processRunner.mockClear();
    const impl = f.processRunner.getMockImplementation();
    f.processRunner.mockImplementation(async (command, args, input) => {
      if (args.includes("write-secret") && args.at(-1) === "attest.cert")
        throw new Error("disk full");
      return impl(command, args, input);
    });
    const result = await run(
      ["refresh-token", "orca-mac-docker-test-123"],
      context(f),
      f.dependencies,
    );
    expect(result.exitCode).toBe(1);
    expect(result.errors[0]).toMatch(/Token refreshed; attestation not renewed/);
    expect(f.certState.cert).toBe(old);
    expect(
      f.processRunner.mock.calls.some(([, , input]) => input === "TOKEN_SENTINEL"),
    ).toBe(true);
  });

  it("watcher refresh skips renewal while the cert has ample validity", async () => {
    const f = await fixture(false);
    await run(["create", "mac-docker"], context(f), f.dependencies);
    f.processRunner.mockClear();
    const { renewAttestation } = await import("../src/lib/attest-host.js");
    const result = await renewAttestation({
      execute: f.processRunner,
      id: ID,
      repo: "JamesMillerBlog/blog",
      secretWrite: SECRET_WRITE,
    });
    expect(result.renewed).toBe(false);
    expect(f.processRunner.mock.calls.some(([, a]) => a.includes("attest.cert") && a.at(-1) === "attest.cert")).toBe(false);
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
    const original = f.processRunner.getMockImplementation();
    f.processRunner.mockImplementation(async (command, args) => {
      if ((stage === "docker" && args[0] === "info") ||
          args[0] === stage || (stage === "ssh" && command === "ssh")) {
        throw new Error("secret-bearing failure");
      }
      return original(command, args);
    });
    const result = await run(["create", "mac-docker"], context(f), f.dependencies);
    expect(result.exitCode).toBe(1);
    expect(JSON.stringify(result)).not.toContain("secret-bearing");
    if (stage === "ssh") expect(f.processRunner).toHaveBeenCalledWith("docker", ["rm", "-f", ID]);
  });

  it("rejects unexpected host bind mount and cleans container", async () => {
    const f = await fixture();
    const original = f.processRunner.getMockImplementation();
    f.processRunner.mockImplementation(async (command, args) => {
      if (args[0] === "inspect") {
        const info = f.info();
        info.Mounts.push({ Type: "bind", Destination: "/host" });
        return JSON.stringify([info]);
      }
      return original(command, args);
    });
    const result = await run(["create", "mac-docker"], context(f), f.dependencies);
    expect(result.errors[0]).toContain("zero host bind mounts");
    expect(f.processRunner).toHaveBeenCalledWith("docker", ["rm", "-f", ID]);
  });

  it("duplicate create does not delete existing instance", async () => {
    const f = await fixture();
    await run(["create", "mac-docker"], context(f), f.dependencies);
    f.processRunner.mockClear();
    const original = f.processRunner.getMockImplementation();
    f.processRunner.mockImplementation(async (command, args) => {
      if (args[0] === "run") throw new Error("name already in use");
      return original(command, args);
    });
    expect((await run(["create", "mac-docker"], context(f), f.dependencies)).exitCode).toBe(1);
    expect(f.processRunner.mock.calls.some(([, args]) => args[0] === "rm")).toBe(false);
  });

  it("refuses changed ownership during destroy", async () => {
    const f = await fixture();
    await run(["create", "mac-docker"], context(f), f.dependencies);
    f.processRunner.mockClear();
    const original = f.processRunner.getMockImplementation();
    f.processRunner.mockImplementation(async (command, args) => {
      if (args[0] === "inspect") {
        const info = f.info();
        info.Config.Labels["dev.sdlc.instance"] = "someone-else";
        return JSON.stringify([info]);
      }
      return original(command, args);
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

  it("create starts a detached host watcher for the container, without host GitHub credentials", async () => {
    const f = await fixture(false);
    f.env.GH_TOKEN = "TOKEN_SENTINEL";
    await run(["create", "mac-docker"], context(f), f.dependencies);
    expect(f.spawnWatcher).toHaveBeenCalledTimes(1);
    const [name, childEnv] = f.spawnWatcher.mock.calls[0];
    expect(name).toBe("orca-mac-docker-test-123");
    expect(childEnv.GH_TOKEN).toBeUndefined();
  });

  it("refresh-token --watch re-mints on the host, replaces the tmpfs token, and stops when the container is gone", async () => {
    const f = await fixture(false);
    await run(["create", "mac-docker"], context(f), f.dependencies);
    f.processRunner.mockClear();
    let clock = Date.now();
    let sleeps = 0;
    const deps = {
      ...f.dependencies,
      now: () => clock,
      sleep: async (ms) => {
        clock += ms;
        // Advance past the first refresh, then remove the container state.
        if (++sleeps === 200) await run(["destroy", "mac-docker"], context(f), f.dependencies);
      },
      watchTiming: { firstDueMs: 1000, pollMs: 1000 },
    };
    const result = await run(["refresh-token", "orca-mac-docker-test-123", "--watch"], context(f), deps);
    expect(result.exitCode).toBe(0);
    expect(result.data.stopped).toBe("container gone");
    expect(result.data.refreshes).toBeGreaterThanOrEqual(1);
    expect(f.processRunner).toHaveBeenCalledWith("docker",
      ["exec", "-i", ID, "sh", "-c", SECRET_WRITE, "write-secret", "token"], "TOKEN_SENTINEL");
    expect(JSON.stringify(result)).not.toContain("TOKEN_SENTINEL");
  });
});
