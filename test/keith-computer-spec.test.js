// keith-computer acceptance tests (JAM-358, Keith item 90). Every case is now a plain `it`
// (promoted from the expected-red `it.fails` spec, PR 75). No Docker, network, model or
// credential access: observations and command execution are injected stubs.
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/commands/recipe.js", () => ({
  CAP_ADD: [
    "CHOWN",
    "DAC_OVERRIDE",
    "FOWNER",
    "KILL",
    "SETGID",
    "SETUID",
    "SYS_CHROOT",
    "SETPCAP",
    "NET_ADMIN",
  ],
  runProcess: vi.fn(() => {
    throw new Error("Real process forbidden in spec");
  }),
  run: vi.fn(() => {
    throw new Error("Real recipe forbidden in spec");
  }),
  restoreRuntimeSecrets: vi.fn(() => {
    throw new Error("Secret restoration forbidden in spec");
  }),
}));
// Prevent accidental host state access if argument parsing changes before DI lands.
vi.mock("node:fs/promises", () =>
  Object.fromEntries(
    [
      "readFile",
      "writeFile",
      "mkdir",
      "mkdtemp",
      "cp",
      "chmod",
      "rm",
      "rename",
      "open",
    ].map((name) => [
      name,
      vi.fn(() => {
        throw new Error("Real filesystem forbidden in spec");
      }),
    ]),
  ),
);
vi.mock("node:child_process", () => ({
  spawn: vi.fn(() => {
    throw new Error("Real spawn forbidden in spec");
  }),
}));
import {
  main,
  NAME,
  CONTAINER,
  validateComputer,
} from "../bin/container-computer.mjs";
import { runProcess, run as recipe } from "../src/commands/recipe.js";
import { readFile } from "node:fs/promises";

const HOSTS = [
  "api.anthropic.com",
  "api.github.com",
  "api.linear.app",
  "github.com",
  "login.onorca.dev",
  "relay.fixture.invalid",
  "www.onorca.dev",
];
const CHECKS = [
  ["REQ-KEITH-04-LINEAR", "linear-read", "keith-computer"],
  ["REQ-KEITH-04-INBOX", "mail-inbox", "keith-computer"],
  ["REQ-KEITH-04-MAIL", "patricia-roundtrip", "keith-computer"],
  ["REQ-KEITH-04-LIST", "item-list", "keith-computer"],
  ["REQ-KEITH-04-ADD", "item-add", "keith-computer"],
  ["REQ-KEITH-04-COMMENT", "item-comment", "keith-computer"],
  ["REQ-KEITH-04-READ", "vault-read", "keith-computer"],
  ["REQ-KEITH-04-WRITE", "vault-write-refused", "keith-computer"],
  ["REQ-KEITH-04-AUTH", "only-app-token", "keith-computer"],
  ["REQ-KEITH-04-WORKER", "contained-worker", "keith-computer"],
  ["REQ-KEITH-04-ROLLBACK", "mac-rollback", "host"],
];
const flags = ["--name", "keith-computer"];
const clone = (value) => structuredClone(value);
function fixture() {
  const input = {
    profile: "keith",
    name: "keith-computer",
    instance: "keith-computer",
    container: "orca-mac-docker-keith-computer",
    transportPort: 17688,
    controlPort: 17689,
    existing: [
      {
        name: "sdlc-computer",
        container: CONTAINER,
        transportPort: 17678,
        controlPort: 17679,
        statePath: "/fixture/sdlc/computer/state.json",
        volumes: ["sdlc-only"],
      },
    ],
    botHome: "/fixture/bots/bot-home",
    vaultRoot: "/fixture/Second Brain",
    relayHost: "relay.fixture.invalid",
    slackConnected: false,
  };
  const observations = {
    uid: 1001,
    effectiveCaps: "0000000000000000",
    boundingCaps: "0000000000000000",
    appToken: {
      path: "/run/sdlc/token",
      exists: true,
      fsType: "tmpfs",
      mode: 0o600,
      uid: 1001,
      repo: "JamesMillerBlog/agent-tools",
    },
    forbiddenPaths: [],
    runSdlcEntries: ["token", "repo", "git-credential", "private-terms"],
    envNames: [],
    keyringAvailable: false,
    claudeCredential: {
      path: "/run/sdlc/claude/oauth-token",
      fsType: "tmpfs",
      mode: 0o400,
      uid: 1001,
      delivery: "stdin",
      imageLayersClean: true,
      outsideTmpfsClean: true,
      allProcessEnvsClean: true,
      inspectClean: true,
      logsClean: true,
    },
    mounts: [
      {
        type: "bind",
        source: "/fixture/Second Brain/Projects/agentic-sdlc",
        destination: "/vault/agentic-sdlc",
        writable: false,
        recursiveReadOnly: true,
      },
      {
        type: "bind",
        source: "/fixture/bots/bot-home",
        destination: "/home/agent/bot-home",
        writable: true,
        credentialScanPassed: true,
      },
      { type: "tmpfs", destination: "/run/sdlc" },
    ],
    egress: {
      hosts: [...HOSTS],
      ports: [443],
      enforce: true,
      arbitraryPublicDenied: true,
      hostDenied: true,
      ipv6Denied: true,
      dnsResolved: true,
    },
  };
  const records = CHECKS.map(([requirement, check, environment]) => ({
    requirement,
    check,
    environment,
    command: ["fixture-check", check],
    exitCode: 0,
    assertions: { verified: true },
    evidence: {
      correlationId: "fixture-correlation",
      head: "a".repeat(40),
      target: "sdlc-computer",
    },
  }));
  const execute = vi.fn(async (command) => {
    if (!command || !Array.isArray(command.argv))
      throw new Error("Expected structured command");
    const row = records.find((record) => record.check === command.check);
    if (!row) throw new Error("Unknown fixture check");
    return clone(row);
  });
  const deps = {
    input,
    observations,
    execute,
    save: vi.fn(),
    remove: vi.fn(),
    correlationId: () => "fixture-correlation",
    now: () => "2026-01-01T00:00:00.000Z",
  };
  const invoke = async (operation, extra = []) => {
    try {
      return {
        exitCode: 0,
        ...(await main([operation, ...flags, ...extra], deps)),
      };
    } catch (error) {
      return {
        exitCode: /^Usage:|^Unknown,/.test(error.message) ? 2 : 1,
        error: error.message,
      };
    }
  };
  return { input, observations, records, deps, invoke };
}
beforeEach(() => vi.clearAllMocks());

describe("current public boundary controls", () => {
  it("retains existing sdlc identity", () => {
    expect(NAME).toBe("sdlc-computer");
    expect(CONTAINER).toBe("orca-mac-docker-computer");
  });
  it.each(["plan", "probe", "checks", "rollback"])(
    "%s runs from injected input only: no host file, process or recipe I/O",
    async (operation) => {
      const f = fixture();
      await f.invoke(operation, operation === "rollback" ? ["--host-confirmed"] : []);
      expect(readFile).not.toHaveBeenCalled();
      expect(runProcess).not.toHaveBeenCalled();
      expect(recipe).not.toHaveBeenCalled();
      expect(f.deps.save).not.toHaveBeenCalled();
    },
  );
  it("keith operations are refused for the default sdlc-computer", async () => {
    const f = fixture();
    await expect(
      main(["plan"], f.deps),
    ).rejects.toThrow(/^Usage: bin\/container-computer.mjs/);
    await expect(
      main(["probe", "--name", "sdlc-computer"], f.deps),
    ).rejects.toThrow(/^Usage:/);
  });
  it("an unknown computer name is refused before any I/O", async () => {
    const f = fixture();
    await expect(
      main(["plan", "--name", "other-computer"], f.deps),
    ).rejects.toThrow(/^Unknown,/);
  });
  it("current validator refuses Keith identity, never silently adopts it", () => {
    expect(() =>
      validateComputer({ Name: "/orca-mac-docker-keith-computer" }, "fixture"),
    ).toThrow("identity mismatch");
  });
});

describe("REQ-KEITH-01: independent computer planning", () => {
  it(
    "plans independent identity, ports, state, proof, profile and recipe receipt",
    async () => {
      const f = fixture();
      const result = await f.invoke("plan");
      expect(result.exitCode).toBe(0);
      expect(result.plan).toMatchObject({
        name: "keith-computer",
        container: "orca-mac-docker-keith-computer",
        instance: "keith-computer",
        transportPort: 17688,
        controlPort: 17689,
      });
      expect(result.plan.statePath).toMatch(
        /computers\/keith-computer\/state.json$/,
      );
      expect(result.plan.proofPath).toMatch(/keith-computer\.proof.json$/);
      expect(result.plan.receiptPath).toMatch(
        /orca-mac-docker-keith-computer\.json$/,
      );
      expect(result.plan.userData).toContain("keith-computer");
      expect(result.plan.volumes).not.toContain("sdlc-only");
      expect(f.deps.execute).not.toHaveBeenCalled();
    },
  );
  it.each(["container", "transportPort", "controlPort", "statePath"])(
    "refuses %s collision without side effects",
    async (field) => {
      const f = fixture();
      f.input[field] = f.input.existing[0][field];
      const result = await f.invoke("plan");
      expect(result).toMatchObject({ exitCode: 1, code: "COMPUTER_COLLISION" });
      expect(f.deps.save).not.toHaveBeenCalled();
      expect(f.deps.execute).not.toHaveBeenCalled();
    },
  );
  it(
    "plans approved memory-only Claude seam without implementing provisioning",
    async () => {
      const f = fixture();
      const result = await f.invoke("plan");
      expect(result.exitCode).toBe(0);
      expect(result.plan.provider).toEqual({
        kind: "claude",
        status: "approved-design-only",
        injection: "stdin-to-tmpfs",
        path: "/run/sdlc/claude/oauth-token",
        mode: 0o400,
        uid: 1001,
        implemented: false,
      });
      expect(result.plan.autoStartBot).toBe(false);
      expect(result.plan.envNames).not.toEqual(
        expect.arrayContaining([
          "GH_TOKEN",
          "GITHUB_TOKEN",
          "ANTHROPIC_API_KEY",
        ]),
      );
    },
  );
});

describe("REQ-KEITH-02: credential and mount observations, metadata only", () => {
  it(
    "accepts only app-token authentication and two exact approved host mounts",
    async () => {
      const f = fixture();
      const result = await f.invoke("probe");
      expect(result).toMatchObject({
        exitCode: 0,
        credentials: { status: "PASS", tokenPath: "/run/sdlc/token" },
        mounts: { status: "PASS" },
      });
    },
  );
  it.each([
    "imageLayersClean",
    "outsideTmpfsClean",
    "allProcessEnvsClean",
    "inspectClean",
    "logsClean",
  ])("rejects Claude credential exposure: %s", async (channel) => {
    const f = fixture();
    f.observations.claudeCredential[channel] = false;
    expect(await f.invoke("probe")).toMatchObject({
      exitCode: 1,
      code: "CREDENTIAL_BOUNDARY",
    });
  });
  it.each(["path", "fsType", "mode", "uid", "delivery"])(
    "rejects invalid Claude tmpfs metadata: %s",
    async (field) => {
      const f = fixture();
      f.observations.claudeCredential[field] = {
        path: "/tmp/claude-credential",
        fsType: "ext4",
        mode: 0o600,
        uid: 0,
        delivery: "env",
      }[field];
      expect(await f.invoke("probe")).toMatchObject({
        exitCode: 1,
        code: "CREDENTIAL_BOUNDARY",
      });
    },
  );
  it.each([
    "GH_TOKEN",
    "GITHUB_TOKEN",
    "ANTHROPIC_API_KEY",
    "CLAUDE_CODE_OAUTH_TOKEN",
  ])("rejects ambient %s by name without reading value", async (name) => {
    const f = fixture();
    f.observations.envNames.push(name);
    expect(await f.invoke("probe")).toMatchObject({
      exitCode: 1,
      code: "CREDENTIAL_BOUNDARY",
    });
  });
  it.each([
    "/home/agent/.config/gh/hosts.yml",
    "/root/.config/gh/hosts.yml",
    "/usr/bin/security",
    "/Users",
    "/Volumes",
    "/var/run/docker.sock",
    "/run/host-services",
  ])("rejects forbidden path %s", async (path) => {
    const f = fixture();
    f.observations.forbiddenPaths.push(path);
    expect(await f.invoke("probe")).toMatchObject({
      exitCode: 1,
      code: "CREDENTIAL_BOUNDARY",
    });
  });
  it.each([
    "missing-token",
    "disk-token",
    "keyring",
    "vault-writable",
    "vault-parent",
    "extra-bind",
    "nested-writable",
    "unclean-bot-home",
  ])("rejects %s", async (kind) => {
    const f = fixture();
    const o = f.observations;
    if (kind === "missing-token") o.appToken.exists = false;
    if (kind === "disk-token") o.appToken.fsType = "ext4";
    if (kind === "keyring") o.keyringAvailable = true;
    if (kind === "vault-writable") o.mounts[0].writable = true;
    if (kind === "vault-parent") o.mounts[0].source = "/fixture/Second Brain";
    if (kind === "extra-bind")
      o.mounts.push({
        type: "bind",
        source: "/fixture/other",
        destination: "/other",
        writable: false,
      });
    if (kind === "nested-writable") o.mounts[0].recursiveReadOnly = false;
    if (kind === "unclean-bot-home") o.mounts[1].credentialScanPassed = false;
    const result = await f.invoke("probe");
    expect(result.exitCode).toBe(1);
    expect(result.code).toMatch(/CREDENTIAL_BOUNDARY|MOUNT_BOUNDARY/);
  });
});

describe("REQ-KEITH-03: exact reviewed egress, never inherited additive defaults", () => {
  it(
    "uses exact approved hosts on TCP443, with resolved denial controls",
    async () => {
      const f = fixture();
      expect(await f.invoke("probe")).toMatchObject({
        exitCode: 0,
        egress: { status: "PASS", hosts: HOSTS, ports: [443] },
      });
    },
  );
  it.each([
    "registry.npmjs.org",
    "opencode.ai",
    "*.github.com",
    "*.onorca.dev",
    "relay.onorca.dev",
    "push.onorca.dev",
    "share.onorca.dev",
    "example.com",
    "host.docker.internal",
  ])(
    "refuses unreviewed host %s; expanding list requires changing acceptance test",
    async (host) => {
      const f = fixture();
      f.observations.egress.hosts.push(host);
      expect(await f.invoke("probe")).toMatchObject({
        exitCode: 1,
        code: "EGRESS_BOUNDARY",
      });
    },
  );
  it(
    "allows Slack only when connected and exact slack.com host approved",
    async () => {
      const f = fixture();
      f.input.slackConnected = true;
      f.observations.egress.hosts.push("slack.com");
      const result = await f.invoke("probe");
      expect(result).toMatchObject({
        exitCode: 0,
        egress: { hosts: [...HOSTS, "slack.com"].sort() },
      });
    },
  );
  it("rejects Slack when disconnected", async () => {
    const f = fixture();
    f.observations.egress.hosts.push("slack.com");
    expect(await f.invoke("probe")).toMatchObject({
      exitCode: 1,
      code: "EGRESS_BOUNDARY",
    });
  });
  it.each([
    "dnsResolved",
    "arbitraryPublicDenied",
    "hostDenied",
    "ipv6Denied",
    "enforce",
  ])("fails closed when %s absent or false", async (field) => {
    const f = fixture();
    f.observations.egress[field] = false;
    expect(await f.invoke("probe")).toMatchObject({
      exitCode: 1,
      code: "EGRESS_BOUNDARY",
    });
  });
});

describe("REQ-KEITH-04: keith-in-container-checks machine records (JAM-359 shape)", () => {
  it(
    "runs every requirement separately, with exit and verified assertions",
    async () => {
      const f = fixture();
      const result = await f.invoke("checks");
      expect(result.exitCode).toBe(0);
      expect(result.records).toHaveLength(CHECKS.length);
      expect(f.deps.execute).toHaveBeenCalledTimes(CHECKS.length);
      expect(
        result.records.map((row) => [
          row.requirement,
          row.check,
          row.environment,
        ]),
      ).toEqual(CHECKS);
      for (const row of result.records) {
        expect(row).toMatchObject({
          status: "PASS",
          exitCode: 0,
          assertions: { verified: true },
        });
        expect(row.command.length).toBeGreaterThan(0);
      }
      const worker = f.deps.execute.mock.calls
        .map(([command]) => command)
        .find((command) => command.check === "contained-worker");
      expect(worker.argv).toEqual(
        expect.arrayContaining(["--on", "sdlc-computer"]),
      );
      expect(worker.argv).not.toContain("--environment");
      expect(worker.environment).toBe("keith-computer");
    },
  );
  it.each([
    "nonzero",
    "missing-exit",
    "false-assertion",
    "wrong-roundtrip",
    "wrong-worker-target",
  ])("%s remains FAIL, not a missing or fabricated PASS", async (kind) => {
    const f = fixture();
    if (kind === "nonzero") f.records[0].exitCode = 7;
    if (kind === "missing-exit") delete f.records[0].exitCode;
    if (kind === "false-assertion") f.records[0].assertions.verified = false;
    if (kind === "wrong-roundtrip")
      f.records[2].evidence.correlationId = "stale-unrelated-reply";
    if (kind === "wrong-worker-target") f.records[9].evidence.target = "host";
    const result = await f.invoke("checks");
    expect(result.exitCode).toBe(1);
    expect(result.records).toHaveLength(CHECKS.length);
    expect(result.records.some((row) => row.status === "FAIL")).toBe(true);
    if (kind === "nonzero") expect(result.records[0].exitCode).toBe(7);
    if (kind === "missing-exit") expect(result.records[0].exitCode).toBeNull();
  });
  it(
    "disabled Slack produces no extra success record and no hidden credential fetch",
    async () => {
      const f = fixture();
      const result = await f.invoke("checks");
      expect(result.exitCode).toBe(0);
      expect(result.records.map((row) => row.check)).toEqual(
        CHECKS.map((row) => row[1]),
      );
      expect(recipe).not.toHaveBeenCalled();
    },
  );
});

describe("REQ-KEITH-05: Mac-owned rollback isolation", () => {
  it(
    "stops Keith only, preserves bot home and leaves sdlc-computer untouched",
    async () => {
      const f = fixture();
      const result = await f.invoke("rollback", ["--host-confirmed"]);
      expect(result).toMatchObject({
        exitCode: 0,
        rollback: {
          environment: "host",
          stopped: "keith-computer",
          originalMacBotRestored: true,
          preservedBotHome: true,
          sdlcComputerUnchanged: true,
        },
      });
      expect(f.deps.remove.mock.calls.flat().join(" ")).not.toContain(
        f.input.botHome,
      );
      expect(f.deps.remove.mock.calls.flat().join(" ")).not.toContain(
        "/fixture/sdlc/computer/",
      );
    },
  );
  it(
    "refuses container-side rollback and never starts duplicate Mac bot",
    async () => {
      const f = fixture();
      const result = await f.invoke("rollback");
      expect(result).toMatchObject({
        exitCode: 1,
        code: "HOST_CONFIRMATION_REQUIRED",
      });
      expect(f.deps.execute).not.toHaveBeenCalled();
    },
  );
});
