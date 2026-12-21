// authtest-computer: a disposable third computer for testing where an Orca account credential
// can live (JAM-349). Stubs only: no Docker, no network, no credential, no sign-in.
import { readFile } from "node:fs/promises";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  profileFor,
  planComputer,
  EGRESS_BASE_HOSTS,
} from "../bin/lib/keith-computer.mjs";
import {
  AUTHTEST_EXTRA_EGRESS_ENV,
  authtestEgressHosts,
  ownedVolumes,
  cleanupAuthtest,
  usageForAuthtest,
} from "../bin/lib/authtest-computer.mjs";
import { validateComputer, main } from "../bin/container-computer.mjs";
import {
  credentialPlan,
  dockerRunArgs,
  keithMounts,
  restoreRuntimeSecrets,
} from "../src/commands/recipe.js";

const golden = JSON.parse(
  await readFile(new URL("./golden/computer-profiles-baseline.json", import.meta.url), "utf8"),
);
const REPO = "JamesMillerBlog/agent-tools";
const FIELDS = ["container", "instance", "transportPort", "controlPort", "stateDir", "statePath", "proofPath", "receiptPath"];

describe("authtest-computer profile", () => {
  it("has its own identity, ports and state dir under the sdlc computers config dir", () => {
    expect(profileFor("authtest-computer", "/cfg")).toEqual({
      name: "authtest-computer",
      kind: "authtest",
      container: "orca-mac-docker-authtest-computer",
      instance: "authtest-computer",
      transportPort: 17698,
      controlPort: 17699,
      stateDir: "/cfg/sdlc/computers/authtest-computer",
      statePath: "/cfg/sdlc/computers/authtest-computer/state.json",
      proofPath: "/cfg/sdlc/computers/authtest-computer.proof.json",
      receiptPath: "/cfg/sdlc/ssh/instances/orca-mac-docker-authtest-computer.json",
    });
  });
  it("shares no identity field with the other two profiles", () => {
    const all = ["sdlc-computer", "keith-computer", "authtest-computer"].map((n) => profileFor(n, "/cfg"));
    for (const f of FIELDS)
      expect(new Set(all.map((p) => p[f])).size, f).toBe(3);
    const ports = all.flatMap((p) => [p.transportPort, p.controlPort]);
    expect(new Set(ports).size).toBe(6);
  });
  it("matches names exactly: no prefix, suffix, case or whitespace variants", () => {
    for (const n of [
      "authtest",
      "authtest-computer-2",
      "authtest-computer ",
      " authtest-computer",
      "AUTHTEST-COMPUTER",
      "authtest-computer/../keith-computer",
      "keith-computer-x",
      "keith-computer2",
      "sdlc-computer2",
      "sdlc",
      "",
    ]) {
      if (n === "") continue; // empty falls to the sdlc default parameter only when undefined
      expect(() => profileFor(n), JSON.stringify(n)).toThrow(/^Unknown,/);
    }
    expect(() => profileFor("")).toThrow(/^Unknown,/);
  });
  it("gives no bind mounts or keith treatment to the authtest instance or lookalikes", () => {
    const env = { SDLC_KEITH_BOT_HOME: "/b", SDLC_KEITH_VAULT_ROOT: "/v" };
    expect(keithMounts({ ...env, ORCA_VM_INSTANCE_ID: "authtest-computer" })).toEqual([]);
    expect(keithMounts({ ...env, ORCA_VM_INSTANCE_ID: "keith-computer-x" })).toEqual([]);
    expect(keithMounts({ ...env, ORCA_VM_INSTANCE_ID: "keith-computer" })).toHaveLength(2);
    const args = dockerRunArgs({
      name: "orca-mac-docker-authtest-computer",
      instance: "authtest-computer",
      repo: REPO,
      image: "img",
      publicKey: "k",
      mounts: keithMounts({ ...env, ORCA_VM_INSTANCE_ID: "authtest-computer" }),
    });
    expect(args).not.toContain("--mount");
    expect(args).not.toContain("-v");
    expect(args).not.toContain("--volume");
  });
  it("plan is keith-only", () => {
    expect(planComputer({ name: "authtest-computer" })).toMatchObject({ exitCode: 1, code: "PROFILE_UNSUPPORTED" });
  });
});

describe("sdlc-computer and keith-computer are byte-identical to the pre-change baseline", () => {
  const savedXdg = process.env.XDG_CONFIG_HOME;
  beforeAll(() => { process.env.XDG_CONFIG_HOME = "/cfg"; });
  afterAll(() => { if (savedXdg === undefined) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME = savedXdg; });
  const input = { name: "keith-computer", botHome: "/b", vaultRoot: "/v" };
  const norm = (a) => a.map((x) => x.replace(/seccomp=.*seccomp-default\.json/, "seccomp=<profile>"));
  const mk = (instance) =>
    norm(
      dockerRunArgs({
        name: `orca-mac-docker-${instance}`,
        instance,
        repo: "o/r",
        image: "img",
        publicKey: "ssh-ed25519 AAAA",
        mounts: keithMounts({ ORCA_VM_INSTANCE_ID: instance, SDLC_KEITH_BOT_HOME: "/b", SDLC_KEITH_VAULT_ROOT: "/v" }),
      }),
    );
  it("profiles", () => {
    expect(JSON.stringify(profileFor("sdlc-computer", "/cfg"))).toBe(JSON.stringify(golden.sdlc));
    expect(JSON.stringify(profileFor("keith-computer", "/cfg"))).toBe(JSON.stringify(golden.keith));
  });
  it("keith plan, with and without optional hosts", () => {
    expect(JSON.stringify(planComputer(input))).toBe(JSON.stringify(golden.keithPlan));
    expect(JSON.stringify(planComputer({ ...input, slackConnected: true, relayHost: "relay.example.com" }))).toBe(
      JSON.stringify(golden.keithPlanSlack),
    );
  });
  it("docker run arguments", () => {
    expect(JSON.stringify({ "sdlc-computer": mk("computer"), "keith-computer": mk("keith-computer") })).toBe(
      JSON.stringify(golden.runArgs),
    );
  });
  it("credential plan for the two existing instances keeps today's behaviour", () => {
    expect(credentialPlan("computer")).toEqual({ providerKey: true, gitHelper: true });
    expect(credentialPlan("keith-computer")).toEqual({ providerKey: false, gitHelper: true });
  });
});

describe("SDLC_AUTHTEST_EXTRA_EGRESS", () => {
  it("is documented under that exact name and empty by default", () => {
    expect(AUTHTEST_EXTRA_EGRESS_ENV).toBe("SDLC_AUTHTEST_EXTRA_EGRESS");
    expect(authtestEgressHosts({})).toEqual([...EGRESS_BASE_HOSTS].sort());
    expect(authtestEgressHosts({ SDLC_AUTHTEST_EXTRA_EGRESS: "" })).toEqual([...EGRESS_BASE_HOSTS].sort());
    expect(authtestEgressHosts({ SDLC_AUTHTEST_EXTRA_EGRESS: "  ,, " })).toEqual([...EGRESS_BASE_HOSTS].sort());
    expect(authtestEgressHosts({ SDLC_AUTHTEST_EXTRA_EGRESS: "none" })).toEqual([...EGRESS_BASE_HOSTS].sort());
  });
  it("adds only validated bare hostnames, sorted and de-duplicated", () => {
    expect(
      authtestEgressHosts({ SDLC_AUTHTEST_EXTRA_EGRESS: "login.example.com, Auth.Example.com,login.example.com,api.github.com" }),
    ).toEqual([...EGRESS_BASE_HOSTS, "auth.example.com", "login.example.com"].sort());
  });
  it("refuses wildcard, IP, scheme, port, path, localhost and host.docker.internal", () => {
    for (const bad of ["*.example.com", "1.2.3.4", "https://x.example.com", "x.example.com:443", "x.example.com/a", "localhost", "host.docker.internal", "-x.example.com", "x_y.example.com"])
      expect(() => authtestEgressHosts({ SDLC_AUTHTEST_EXTRA_EGRESS: `ok.example.com,${bad}` }), bad).toThrow(/SDLC_AUTHTEST_EXTRA_EGRESS/);
  });
});

describe("credential plan", () => {
  it("gives authtest-computer no provider key and no git credential helper", () => {
    expect(credentialPlan("authtest-computer")).toEqual({ providerKey: false, gitHelper: false });
  });
  it("matches instance names exactly", () => {
    for (const n of ["authtest-computer-2", "authtest", "keith-computer-x", "computer2"])
      expect(credentialPlan(n), n).toEqual({ providerKey: true, gitHelper: true });
  });
  it("restoreRuntimeSecrets for authtest writes no OpenCode key and no git helper, and reads no Keychain", async () => {
    const cfg = await mkdtemp(join(tmpdir(), "authtest-restore-"));
    try {
      const id = "b".repeat(64);
      await mkdir(join(cfg, "sdlc/ssh/instances"), { recursive: true });
      await writeFile(join(cfg, "sdlc/ssh/instances/orca-mac-docker-authtest-computer.json"), JSON.stringify({ id, repo: REPO }));
      const calls = [];
      const processRunner = vi.fn(async (cmd, argv, stdin) => {
        calls.push([cmd, argv]);
        if (argv[0] === "inspect")
          return JSON.stringify([
            {
              Name: "/orca-mac-docker-authtest-computer",
              Config: { Labels: { "dev.sdlc.recipe": "mac-docker", "dev.sdlc.instance": "authtest-computer", "dev.sdlc.repo": REPO } },
            },
          ]);
        return "";
      });
      await restoreRuntimeSecrets("orca-mac-docker-authtest-computer", REPO, { HOME: cfg, XDG_CONFIG_HOME: cfg }, {
        processRunner,
        loadDenylist: async () => {},
        readTerms: async () => "terms",
      });
      expect(calls.some(([cmd]) => cmd === "/usr/bin/security")).toBe(false);
      const written = calls.filter(([, a]) => a.includes("write-secret")).map(([, a]) => a[a.length - 1]);
      expect(written.sort()).toEqual(["private-terms", "repo"]);
    } finally {
      await rm(cfg, { recursive: true, force: true });
    }
  });
});

describe("authtest destroy cleanup removes only its own things", () => {
  const profile = profileFor("authtest-computer", "/cfg");
  const info = {
    Name: "/orca-mac-docker-authtest-computer",
    Config: { Labels: { "dev.sdlc.instance": "authtest-computer" } },
    Mounts: [
      { Type: "tmpfs", Destination: "/run/sdlc" },
      { Type: "volume", Name: "anon-vol-1", Destination: "/data" },
      { Type: "volume", Name: "anon-vol-2", Destination: "/more" },
    ],
  };
  it("collects only volume mounts, and nothing from a foreign container", () => {
    expect(ownedVolumes(info, profile)).toEqual(["anon-vol-1", "anon-vol-2"]);
    expect(ownedVolumes({ ...info, Name: "/orca-mac-docker-keith-computer" }, profile)).toEqual([]);
    expect(ownedVolumes({ ...info, Config: { Labels: { "dev.sdlc.instance": "keith-computer" } } }, profile)).toEqual([]);
    expect(ownedVolumes({ ...info, Mounts: [{ Type: "bind", Source: "/x", Destination: "/y" }] }, profile)).toEqual([]);
    expect(ownedVolumes(null, profile)).toEqual([]);
  });
  it("removes its volumes, state dir, proof marker and watcher log, and nothing else", async () => {
    const execute = vi.fn(async () => "");
    const removed = [];
    const remove = vi.fn(async (path, opts) => removed.push([path, opts]));
    await cleanupAuthtest({ profile, volumes: ["anon-vol-1", "anon-vol-2"], execute, remove });
    expect(execute.mock.calls).toEqual([
      ["docker", ["volume", "rm", "anon-vol-1"]],
      ["docker", ["volume", "rm", "anon-vol-2"]],
    ]);
    expect(removed.map(([p]) => p).sort()).toEqual(
      [
        "/cfg/sdlc/computers/authtest-computer",
        "/cfg/sdlc/computers/authtest-computer.proof.json",
        "/cfg/sdlc/ssh/instances/orca-mac-docker-authtest-computer.json.refresh.log",
      ].sort(),
    );
    for (const [, opts] of removed) expect(opts).toMatchObject({ force: true });
    expect(removed.find(([p]) => p.endsWith("authtest-computer"))[1]).toMatchObject({ recursive: true });
  });
  it("refuses to clean any other profile or a tampered state dir", async () => {
    const execute = vi.fn(async () => "");
    const remove = vi.fn();
    for (const bad of [profileFor("sdlc-computer", "/cfg"), profileFor("keith-computer", "/cfg"), { ...profile, stateDir: "/cfg/sdlc/computer" }, { ...profile, stateDir: "/" }])
      await expect(cleanupAuthtest({ profile: bad, volumes: ["v"], execute, remove })).rejects.toThrow(/authtest/);
    expect(execute).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
  });
  it("refuses malformed volume names", async () => {
    const execute = vi.fn(async () => "");
    await expect(cleanupAuthtest({ profile, volumes: ["-f", "a b"], execute, remove: vi.fn() })).rejects.toThrow(/volume/);
    expect(execute).not.toHaveBeenCalled();
  });
});

describe("validateComputer accepts authtest only under its own profile and with no binds", () => {
  const authtest = profileFor("authtest-computer");
  const id = "c".repeat(64);
  const inspectFor = (profile, mounts = []) => ({
    Name: `/${profile.container}`,
    Id: id,
    Config: {
      Labels: { "dev.sdlc.recipe": "mac-docker", "dev.sdlc.instance": profile.instance, "dev.sdlc.repo": REPO },
      Env: ["SDLC_EGRESS=enforce"],
    },
    Mounts: mounts,
    HostConfig: {
      CapAdd: ["CHOWN", "DAC_OVERRIDE", "FOWNER", "KILL", "SETGID", "SETUID", "SYS_CHROOT", "SETPCAP", "NET_ADMIN"],
      Tmpfs: { "/run/sdlc": "rw" },
      CapDrop: ["ALL"],
      SecurityOpt: ["no-new-privileges", "seccomp=/x.json"],
      PidsLimit: 1024,
      Memory: 4294967296,
      MemorySwap: 4294967296,
    },
    NetworkSettings: { Ports: { "22/tcp": [{ HostIp: "127.0.0.1", HostPort: "2222" }] } },
  });
  it("is accepted alone and refuses the keith binds", () => {
    expect(() => validateComputer(inspectFor(authtest), id, authtest)).not.toThrow();
    expect(() => validateComputer(inspectFor(authtest), id)).toThrow("identity mismatch");
    const binds = [
      { Type: "bind", Source: "/x", Destination: "/vault/agentic-sdlc", RW: false },
      { Type: "bind", Source: "/x", Destination: "/home/agent/bot-home", RW: true },
    ];
    for (const b of binds) expect(() => validateComputer(inspectFor(authtest, [b]), id, authtest)).toThrow("hardening mismatch");
  });
});

describe("CLI surface", () => {
  it("refuses bind flags, keith-only operations and prove before any docker call", async () => {
    for (const args of [
      ["create", "--name", "authtest-computer", "--bot-home", "/b"],
      ["create", "--name", "authtest-computer", "--vault-root", "/v"],
      ["prove", "--name", "authtest-computer"],
      ["plan", "--name", "authtest-computer"],
      ["probe", "--name", "authtest-computer"],
      ["checks", "--name", "authtest-computer"],
    ])
      await expect(main(args), args.join(" ")).rejects.toThrow(/^Usage:/);
  });
  it("rejects a prefix lookalike name", async () => {
    await expect(main(["status", "--name", "authtest-computer-2"])).rejects.toThrow(/^Unknown,/);
  });
  it("refuses an invalid extra-egress value before any docker call", async () => {
    const prev = process.env[AUTHTEST_EXTRA_EGRESS_ENV];
    process.env[AUTHTEST_EXTRA_EGRESS_ENV] = "*.example.com";
    try {
      await expect(main(["create", "--name", "authtest-computer"])).rejects.toThrow(/SDLC_AUTHTEST_EXTRA_EGRESS/);
    } finally {
      if (prev === undefined) delete process.env[AUTHTEST_EXTRA_EGRESS_ENV];
      else process.env[AUTHTEST_EXTRA_EGRESS_ENV] = prev;
    }
  });
  it("names authtest-computer in the usage text and says create takes no bind flags", () => {
    expect(usageForAuthtest()).toMatch(/authtest-computer/);
    expect(usageForAuthtest()).toMatch(/SDLC_AUTHTEST_EXTRA_EGRESS/);
  });
});
