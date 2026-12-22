// Failing-first tests for making Claude available to orcad inside keith-computer (JAM-349, item 104).
// No Docker, no network, no real credential: temp dirs, synthetic needles, and stubs only.
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  allowedHosts,
  evaluateProbe,
  planComputer,
  profileFor,
} from "../bin/lib/keith-computer.mjs";
import {
  CLAUDE_BIN_DIR,
  CLAUDE_BIN_PATH,
  CLAUDE_BINARY_PATH,
  CLAUDE_INSTALL_DIR,
  CLAUDE_RELEASES,
  CLAUDE_SETTINGS_PATH,
  CLAUDE_VERSION,
  CLAUDE_VERSION_PATH,
  KEITH_TOOLS_PATH_FLAG,
  buildClaudeSettingsJson,
  buildClaudeWrapperScript,
  claudePlatformForArch,
  ensureCachedClaudeBinary,
  installKeithClaude,
  readKeithClaudeStatus,
} from "../bin/lib/keith-claude.mjs";

const REPO = "JamesMillerBlog/agent-tools";
const EXPECTED_HOSTS = [
  "api.anthropic.com",
  "api.github.com",
  "api.linear.app",
  "github.com",
  "login.onorca.dev",
  "www.onorca.dev",
];

function validClaudeCli(overrides = {}) {
  return {
    installed: true,
    detected: true,
    path: CLAUDE_BIN_PATH,
    binDir: CLAUDE_BIN_DIR,
    binaryPath: CLAUDE_BINARY_PATH,
    settingsPath: CLAUDE_SETTINGS_PATH,
    ownerUid: 0,
    readOnlyForAgent: true,
    onOrcadPath: true,
    version: CLAUDE_VERSION,
    ...overrides,
  };
}

function makeProbeInput() {
  return {
    name: "keith-computer",
    botHome: "/fixture/bot-home",
    vaultRoot: "/fixture/vault",
    slackConnected: false,
  };
}

function makeObs(claudeCli = validClaudeCli()) {
  return {
    uid: 1001,
    effectiveCaps: "0000000000000000",
    boundingCaps: "0000000000000000",
    appToken: {
      path: "/run/sdlc/token",
      exists: true,
      fsType: "tmpfs",
      mode: 0o600,
      uid: 1001,
      repo: REPO,
    },
    forbiddenPaths: [],
    runSdlcEntries: ["token", "repo", "claude-credential", ".claude-credential.delivery"],
    envNames: [],
    keyringAvailable: false,
    claudeCredential: {
      path: "/run/sdlc/claude-credential",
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
    ...(claudeCli !== undefined ? { claudeCli } : {}),
    mounts: [
      {
        type: "bind",
        source: "/fixture/vault/Projects/agentic-sdlc",
        destination: "/vault/agentic-sdlc",
        writable: false,
        recursiveReadOnly: true,
      },
      {
        type: "bind",
        source: "/fixture/bot-home",
        destination: "/home/agent/bot-home",
        writable: true,
        credentialScanPassed: true,
      },
      { type: "tmpfs", destination: "/run/sdlc" },
    ],
    egress: {
      hosts: [...EXPECTED_HOSTS],
      ports: [443],
      enforce: true,
      dnsResolved: true,
      arbitraryPublicDenied: true,
      hostDenied: true,
      ipv6Denied: true,
    },
  };
}

describe("JAM-349 plan shows pinned read-only claudeCli without changing provider seam", () => {
  it("plan includes claudeCli metadata and keeps provider seam intact", () => {
    const r = planComputer({
      name: "keith-computer",
      botHome: "/fixture/bot-home",
      vaultRoot: "/fixture/vault",
    });
    expect(r.exitCode).toBe(0);
    expect(r.plan.provider).toEqual({
      kind: "claude",
      status: "approved-design-only",
      injection: "stdin-to-tmpfs",
      path: "/run/sdlc/claude-credential",
      mode: 0o400,
      uid: 1001,
      implemented: false,
    });
    expect(r.plan.claudeCli).toMatchObject({
      installedPath: CLAUDE_INSTALL_DIR,
      binDir: CLAUDE_BIN_DIR,
      binPath: CLAUDE_BIN_PATH,
      binaryPath: CLAUDE_BINARY_PATH,
      settingsPath: CLAUDE_SETTINGS_PATH,
      version: CLAUDE_VERSION,
      readOnlyForAgent: true,
      pinned: true,
      checksumVerified: true,
      cacheSource: "host-build-cache",
      credentialMode: "apiKeyHelper",
      detected: true,
    });
  });
});

describe("JAM-349 egress allowlist stays exact and unchanged", () => {
  it("matches the exact six approved hosts with no npm or CDN host added", () => {
    expect(allowedHosts({})).toEqual(EXPECTED_HOSTS);
    expect(allowedHosts({})).not.toContain("registry.npmjs.org");
    expect(allowedHosts({})).not.toContain("downloads.claude.ai");
    expect(allowedHosts({})).not.toContain("claude.ai");
  });
});

describe("JAM-349 probe validates claudeCli detection and read-only boundary", () => {
  it("accepts valid detected read-only claudeCli on orcad PATH", () => {
    const r = evaluateProbe(makeProbeInput(), makeObs(validClaudeCli()));
    expect(r.exitCode).toBe(0);
    expect(r.claudeCli).toMatchObject({
      status: "PASS",
      detected: true,
      path: CLAUDE_BIN_PATH,
      readOnlyForAgent: true,
      onOrcadPath: true,
      version: CLAUDE_VERSION,
    });
  });

  it.each([
    ["not installed", validClaudeCli({ installed: false })],
    ["not detected", validClaudeCli({ detected: false })],
    ["writable by agent", validClaudeCli({ readOnlyForAgent: false })],
    ["owned by agent uid 1001", validClaudeCli({ ownerUid: 1001 })],
    ["missing from orcad PATH", validClaudeCli({ onOrcadPath: false })],
    ["wrong bin path", validClaudeCli({ path: "/home/agent/.local/bin/claude" })],
    ["wrong binDir", validClaudeCli({ binDir: "/tmp/bin" })],
    ["wrong binaryPath", validClaudeCli({ binaryPath: "/tmp/claude" })],
    ["wrong settingsPath", validClaudeCli({ settingsPath: "/home/agent/.claude/settings.json" })],
  ])("rejects claudeCli when %s", (_label, cli) => {
    const r = evaluateProbe(makeProbeInput(), makeObs(cli));
    expect(r).toMatchObject({ exitCode: 1, code: "CLAUDE_CLI_BOUNDARY" });
  });
});

describe("JAM-349 pinned checksum-verified host cache & wrapper/settings", () => {
  it("pins linux-arm64 and linux-x64 with valid 64-hex SHA-256 checksums", () => {
    expect(claudePlatformForArch("aarch64")).toBe("linux-arm64");
    expect(claudePlatformForArch("arm64")).toBe("linux-arm64");
    expect(claudePlatformForArch("x86_64")).toBe("linux-x64");
    expect(claudePlatformForArch("x64")).toBe("linux-x64");
    expect(() => claudePlatformForArch("riscv64")).toThrow(/unsupported/i);

    for (const platform of ["linux-arm64", "linux-x64"]) {
      const release = CLAUDE_RELEASES[platform];
      expect(release.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(release.size).toBeGreaterThan(0);
      expect(release.url).toMatch(/^https:\/\/downloads\.claude\.ai\/claude-code-releases\//);
    }
  });

  it("wrapper and settings consume /run/sdlc/claude-credential via apiKeyHelper without env vars or logs", () => {
    const settings = JSON.parse(buildClaudeSettingsJson());
    expect(settings).toEqual({
      apiKeyHelper: "/bin/cat /run/sdlc/claude-credential",
    });

    const wrapper = buildClaudeWrapperScript();
    expect(wrapper.startsWith("#!/bin/sh\n")).toBe(true);
    expect(wrapper).toContain(`exec ${CLAUDE_BINARY_PATH} --settings ${CLAUDE_SETTINGS_PATH} "$@"`);
    for (const forbidden of [
      "ANTHROPIC_API_KEY",
      "CLAUDE_CODE_OAUTH_TOKEN",
      "GH_TOKEN",
      "GITHUB_TOKEN",
      "curl ",
      "npm ",
      "echo ",
      "printf ",
    ]) {
      expect(wrapper).not.toContain(forbidden);
    }
  });

  it("reuses a checksum-matching cached binary without downloading", async () => {
    const cacheDir = await mkdtemp(join(tmpdir(), "keith-claude-cache-"));
    try {
      const payload = Buffer.from("synthetic-claude-binary-bytes");
      const sha256 = createHash("sha256").update(payload).digest("hex");
      const targetDir = join(cacheDir, CLAUDE_VERSION, "linux-arm64");
      await mkdir(targetDir, { recursive: true });
      const cachedPath = join(targetDir, "claude");
      await writeFile(cachedPath, payload);

      const download = vi.fn(() => {
        throw new Error("should not download when cache matches");
      });
      const result = await ensureCachedClaudeBinary("linux-arm64", {
        cacheRoot: cacheDir,
        download,
        releases: {
          "linux-arm64": {
            url: "https://downloads.claude.ai/claude-code-releases/test/linux-arm64/claude",
            sha256,
            size: payload.length,
          },
        },
      });
      expect(result).toBe(cachedPath);
      expect(download).not.toHaveBeenCalled();
    } finally {
      await rm(cacheDir, { recursive: true, force: true });
    }
  });

  it("fails closed on SHA-256 mismatch and leaves no bogus file in cache", async () => {
    const cacheDir = await mkdtemp(join(tmpdir(), "keith-claude-bad-"));
    try {
      const badPayload = Buffer.from("corrupted-bytes");
      const download = vi.fn(async (_url, dest) => {
        await writeFile(dest, badPayload);
      });
      await expect(
        ensureCachedClaudeBinary("linux-arm64", {
          cacheRoot: cacheDir,
          download,
          releases: {
            "linux-arm64": {
              url: "https://downloads.claude.ai/claude-code-releases/test/linux-arm64/claude",
              sha256: "0".repeat(64),
              size: badPayload.length,
            },
          },
        }),
      ).rejects.toThrow(/checksum|size/i);
      const cachedPath = join(cacheDir, CLAUDE_VERSION, "linux-arm64", "claude");
      await expect(readFile(cachedPath)).rejects.toThrow();
    } finally {
      await rm(cacheDir, { recursive: true, force: true });
    }
  });

  it("installKeithClaude installs root-owned read-only layout and writes keith-tools-path flag", async () => {
    const calls = [];
    const exec = vi.fn(async (file, args, stdin) => {
      calls.push({ file, args, stdin });
      if (args.includes("uname")) return "aarch64\n";
      return "";
    });
    const result = await installKeithClaude({
      profile: profileFor("keith-computer"),
      exec,
      ensureBinary: vi.fn(async () => "/fixture/cache/claude"),
    });
    expect(result).toMatchObject({
      installed: true,
      platform: "linux-arm64",
      version: CLAUDE_VERSION,
      binPath: CLAUDE_BIN_PATH,
      flagPath: KEITH_TOOLS_PATH_FLAG,
    });
    const joined = calls.map((c) => `${c.file} ${c.args.join(" ")}`).join("\n");
    expect(joined).toContain(`/fixture/cache/claude orca-mac-docker-keith-computer:${CLAUDE_BINARY_PATH}`);
    expect(joined).toContain("chown -R root:root /opt/keith-tools");
    expect(joined).toContain("chmod 755 /opt/keith-tools /opt/keith-tools/bin /opt/keith-tools/libexec /opt/keith-tools/libexec/claude /opt/keith-tools/bin/claude");
    expect(joined).toContain(`chmod 644 ${CLAUDE_SETTINGS_PATH} ${CLAUDE_VERSION_PATH}`);
    expect(joined).toContain(KEITH_TOOLS_PATH_FLAG);
    // Must never contain any credential or forbidden env var
    const allInputs = calls.map((c) => String(c.stdin ?? "")).join("\n");
    expect(allInputs).not.toMatch(/sk-ant-|ANTHROPIC_API_KEY|CLAUDE_CODE_OAUTH_TOKEN/);
  });

  it("installKeithClaude refuses sdlc-computer and authtest-computer", async () => {
    const exec = vi.fn();
    await expect(
      installKeithClaude({ profile: profileFor("sdlc-computer"), exec }),
    ).rejects.toThrow(/keith-computer/i);
    await expect(
      installKeithClaude({ profile: profileFor("authtest-computer"), exec }),
    ).rejects.toThrow(/keith-computer/i);
    expect(exec).not.toHaveBeenCalled();
  });

  it("readKeithClaudeStatus reports detected read-only metadata without reading credentials", async () => {
    const exec = vi.fn(async () =>
      JSON.stringify({
        installed: true,
        detected: true,
        path: CLAUDE_BIN_PATH,
        binDir: CLAUDE_BIN_DIR,
        binaryPath: CLAUDE_BINARY_PATH,
        settingsPath: CLAUDE_SETTINGS_PATH,
        ownerUid: 0,
        readOnlyForAgent: true,
        onOrcadPath: true,
        version: CLAUDE_VERSION,
      }),
    );
    const status = await readKeithClaudeStatus(profileFor("keith-computer"), { exec });
    expect(status).toMatchObject({
      installed: true,
      detected: true,
      readOnlyForAgent: true,
      onOrcadPath: true,
      path: CLAUDE_BIN_PATH,
      version: CLAUDE_VERSION,
    });
    expect(exec.mock.calls[0][1].join(" ")).not.toContain("claude-credential");
  });
});

describe("JAM-349 restart wiring and sdlc-computer isolation", () => {
  it("computer-supervisor prepends /opt/keith-tools/bin to orcad PATH only when keith-tools-path flag exists", async () => {
    const supervisor = await readFile(
      new URL("../bin/lib/computer-supervisor.mjs", import.meta.url),
      "utf8",
    );
    expect(supervisor).toContain("keith-tools-path");
    expect(supervisor).toContain("/opt/keith-tools/bin");
    const flagIdx = supervisor.indexOf("keith-tools-path");
    const spawnIdx = supervisor.indexOf("spawn(");
    expect(flagIdx).toBeGreaterThan(-1);
    expect(flagIdx).toBeLessThan(spawnIdx);
  });

  it("keith-observe emits claudeCli metadata without reading /run/sdlc/claude-credential contents", async () => {
    const observe = await readFile(
      new URL("../bin/lib/keith-observe.mjs", import.meta.url),
      "utf8",
    );
    expect(observe).toContain("observeClaudeCli");
    expect(observe).toContain("/opt/keith-tools/bin/claude");
    expect(observe).toContain("/opt/sdlc-orca/keith-tools-path");
    expect(observe).toContain("readOnlyForAgent");
  });

  it("synthetic credential needle never appears in wrapper or settings", () => {
    const syntheticNeedle = "sk-ant-SYNTHETIC-TEST-NEEDLE-NEVER-LEAK-123456";
    const wrapper = buildClaudeWrapperScript();
    const settings = buildClaudeSettingsJson();
    expect(wrapper).not.toContain(syntheticNeedle);
    expect(settings).not.toContain(syntheticNeedle);
  });
});
