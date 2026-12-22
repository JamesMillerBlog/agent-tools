// Tests for making Claude available to orcad inside keith-computer (JAM-349, item 104).
// Setup-token design: own long-lived token from `claude setup-token`, injected via stdin
// to /run/sdlc/claude/oauth-token (0400, uid 1001, tmpfs dir 0700), read ONLY by the
// /opt/keith-tools/bin/claude wrapper into CLAUDE_CODE_OAUTH_TOKEN for that child process.
// Covers PR 114 review MUST 1-4 and NICE 1/4/5/6.
import { createHash } from "node:crypto";
import { chmod, lstat, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  CLAUDE_CONFIG_DIR,
  CLAUDE_CREDENTIAL_PATH,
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
  CLAUDE_LIBEXEC_DIR,
  CLAUDE_RELEASES,
  CLAUDE_VERSION,
  CLAUDE_VERSION_PATH,
  KEITH_ORCAD_ENV,
  KEITH_TOOLS_PATH_FLAG,
  buildClaudeWrapperScript,
  buildDownloadArgs,
  claudePlatformForArch,
  ensureCachedClaudeBinary,
  installKeithClaude,
  readKeithClaudeStatus,
} from "../bin/lib/keith-claude.mjs";
import { CLAUDE_WRITE, injectClaudeCredential } from "../bin/lib/keith-host.mjs";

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
    libexecDir: CLAUDE_LIBEXEC_DIR,
    binaryPath: CLAUDE_BINARY_PATH,
    installDir: CLAUDE_INSTALL_DIR,
    versionPath: CLAUDE_VERSION_PATH,
    flagPath: KEITH_TOOLS_PATH_FLAG,
    ownerUid: 0,
    readOnlyForAgent: true,
    onOrcadPath: true,
    version: CLAUDE_VERSION,
    ...overrides,
  };
}

function validRunSdlcClaude(overrides = {}) {
  return {
    exists: true,
    isDirectory: true,
    isSymbolicLink: false,
    fsType: "tmpfs",
    mode: 0o700,
    uid: 1001,
    gid: 1001,
    nlink: 2,
    totalBytes: 128,
    walkEntries: 1,
    walkTruncated: false,
    entries: [
      {
        name: "oauth-token",
        isFile: true,
        isDirectory: false,
        isSymbolicLink: false,
        mode: 0o400,
        uid: 1001,
        gid: 1001,
        nlink: 1,
        size: 128,
      },
    ],
    ...overrides,
  };
}

function claudeFileEntry(name, overrides = {}) {
  return {
    name,
    isFile: true,
    isDirectory: false,
    isSymbolicLink: false,
    mode: 0o600,
    uid: 1001,
    gid: 1001,
    nlink: 1,
    size: 137,
    ...overrides,
  };
}

function claudeDirEntry(name, overrides = {}) {
  return {
    name,
    isFile: false,
    isDirectory: true,
    isSymbolicLink: false,
    mode: 0o700,
    uid: 1001,
    gid: 1001,
    nlink: 2,
    size: 40,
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

function makeObs(claudeCli = validClaudeCli(), runSdlcClaude = validRunSdlcClaude(), omitRunSdlcClaude = false) {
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
    runSdlcEntries: ["token", "repo", "claude", ".claude-credential.delivery"],
    ...(!omitRunSdlcClaude ? { runSdlcClaude } : {}),
    envNames: [],
    keyringAvailable: false,
    claudeCredential: {
      path: CLAUDE_CREDENTIAL_PATH,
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

describe("JAM-349 setup-token design: /run/sdlc/claude/oauth-token + wrapper child-only env", () => {
  it("plan describes setup-token wrapper at /opt/keith-tools/bin/claude and tmpfs CLAUDE_CONFIG_DIR", () => {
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
      path: "/run/sdlc/claude/oauth-token",
      mode: 0o400,
      uid: 1001,
      implemented: false,
    });
    expect(r.plan.claudeCli).toMatchObject({
      installedPath: CLAUDE_INSTALL_DIR,
      binDir: CLAUDE_BIN_DIR,
      libexecDir: CLAUDE_LIBEXEC_DIR,
      binPath: CLAUDE_BIN_PATH,
      binaryPath: CLAUDE_BINARY_PATH,
      versionPath: CLAUDE_VERSION_PATH,
      version: CLAUDE_VERSION,
      configDir: CLAUDE_CONFIG_DIR,
      credentialsPath: CLAUDE_CREDENTIAL_PATH,
      readOnlyForAgent: true,
      pinned: true,
      checksumVerified: true,
      cacheSource: "host-build-cache",
      credentialMode: "setup-token-wrapper-env",
      detected: true,
    });
    expect(r.plan.envNames).not.toContain("CLAUDE_CODE_OAUTH_TOKEN");
    expect(r.plan.envNames).not.toContain("ANTHROPIC_API_KEY");
  });

  it("injectClaudeCredential writes setup-token to /run/sdlc/claude/oauth-token (0400, uid 1001, tmpfs dir 0700)", async () => {
    const token = "sk-ant-oat01-fixture-setup-token-0000";
    const execute = vi.fn(async () => "");
    const result = await injectClaudeCredential(token, { execute });
    const [cmd, argv, stdin] = execute.mock.calls[0];
    expect(cmd).toBe("docker");
    expect(stdin).toBe(token);
    expect(JSON.stringify([argv, result])).not.toContain(token);
    expect(CLAUDE_WRITE).toMatch(/stat -f -c %T \/run\/sdlc.*tmpfs/);
    expect(CLAUDE_WRITE).toMatch(/stat -f -c %T \/run\/sdlc\/claude.*tmpfs/);
    expect(CLAUDE_WRITE).toContain("-m 700 /run/sdlc/claude");
    expect(CLAUDE_WRITE).toContain("chmod 0400");
    expect(CLAUDE_WRITE).toContain("chown 1001:1001");
    expect(CLAUDE_WRITE).toContain("/run/sdlc/claude/oauth-token");
    expect(CLAUDE_WRITE).not.toContain("/run/sdlc/claude-credential");
    expect(CLAUDE_WRITE).not.toContain(".credentials.json");
    expect(result).toEqual({
      injected: true,
      path: "/run/sdlc/claude/oauth-token",
      mode: "0400",
      uid: 1001,
    });
  });

  it("injectClaudeCredential rejects old OAuth JSON blob starting with '{'", async () => {
    const execute = vi.fn();
    await expect(
      injectClaudeCredential('{"claudeAiOauth":{"accessToken":"fixture"}}', { execute }),
    ).rejects.toThrow(/JSON|setup-token/i);
    await expect(
      injectClaudeCredential('  {"claudeAiOauth":{}}', { execute }),
    ).rejects.toThrow(/JSON|setup-token/i);
    expect(execute).not.toHaveBeenCalled();
  });

  it("wrapper sets CLAUDE_CODE_OAUTH_TOKEN ONLY for its exec'd child and disables updates/telemetry (no apiKeyHelper)", () => {
    const wrapper = buildClaudeWrapperScript();
    expect(wrapper.startsWith("#!/bin/sh\n")).toBe(true);
    expect(wrapper).toContain("export CLAUDE_CONFIG_DIR=/run/sdlc/claude");
    expect(wrapper).toContain("export DISABLE_AUTOUPDATER=1");
    expect(wrapper).toContain("export DISABLE_TELEMETRY=1");
    expect(wrapper).toContain("export DISABLE_ERROR_REPORTING=1");
    expect(wrapper).toContain("export CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1");
    expect(wrapper).toContain("cat /run/sdlc/claude/oauth-token");
    expect(wrapper).toContain("CLAUDE_CODE_OAUTH_TOKEN");
    expect(wrapper).toContain(`exec ${CLAUDE_BINARY_PATH} "$@"`);
    expect(wrapper).not.toContain("apiKeyHelper");
    expect(wrapper).not.toContain("--settings");
    expect(wrapper).not.toContain("ANTHROPIC_API_KEY");
    expect(wrapper).not.toContain("echo ");
    expect(wrapper).not.toContain("printf ");
  });

  it("probe accepts valid /run/sdlc/claude tmpfs dir with 0400 oauth-token", () => {
    const r = evaluateProbe(makeProbeInput(), makeObs(validClaudeCli(), validRunSdlcClaude()));
    expect(r.exitCode).toBe(0);
    expect(r.credentials).toMatchObject({ status: "PASS", claudeCredential: "tmpfs-only" });
    expect(r.claudeCli).toMatchObject({ status: "PASS", detected: true });
  });

  it("probe accepts signed-out /run/sdlc/claude with only Orca runtime files and reports claudeCredential absent", () => {
    const obs = makeObs(
      validClaudeCli(),
      validRunSdlcClaude({
        entries: [
          claudeFileEntry("keybindings.json", { size: 137 }),
          claudeFileEntry("orca-agent-view.json", { size: 142 }),
          claudeFileEntry("settings.json", { size: 59392 }),
        ],
      }),
    );
    delete obs.claudeCredential;
    const r = evaluateProbe(makeProbeInput(), obs);
    expect(r.exitCode).toBe(0);
    expect(r.credentials).toMatchObject({ status: "PASS", claudeCredential: "absent" });
    expect(r.claudeCli).toMatchObject({ status: "PASS", detected: true });
  });

  it("probe accepts /run/sdlc/claude with Orca files, oauth-token, CLI files, and allowlisted 0700 subdirs", () => {
    const obs = makeObs(
      validClaudeCli(),
      validRunSdlcClaude({
        entries: [
          claudeFileEntry("oauth-token", { mode: 0o400, size: 128 }),
          claudeFileEntry("keybindings.json", { size: 137 }),
          claudeFileEntry("orca-agent-view.json", { size: 142 }),
          claudeFileEntry("settings.json", { size: 1024 * 1024 }),
          claudeFileEntry("settings.local.json", { size: 64 }),
          claudeFileEntry(".claude.json", { size: 256 }),
          claudeFileEntry("history.jsonl", { size: 512 }),
          claudeDirEntry("projects"),
          claudeDirEntry("sessions"),
        ],
      }),
    );
    const r = evaluateProbe(makeProbeInput(), obs);
    expect(r.exitCode).toBe(0);
    expect(r.credentials).toMatchObject({ status: "PASS", claudeCredential: "tmpfs-only" });
    expect(r.claudeCli).toMatchObject({ status: "PASS", detected: true });
  });

  it("probe accepts empty signed-out /run/sdlc/claude dir and reports claudeCredential absent", () => {
    const obs = makeObs(validClaudeCli(), validRunSdlcClaude({ entries: [] }));
    delete obs.claudeCredential;
    const r = evaluateProbe(makeProbeInput(), obs);
    expect(r.exitCode).toBe(0);
    expect(r.credentials).toMatchObject({ status: "PASS", claudeCredential: "absent" });
  });

  it("probe still rejects CLAUDE_CODE_OAUTH_TOKEN in non-claude process env", () => {
    const obs = makeObs(validClaudeCli(), validRunSdlcClaude());
    obs.envNames = ["CLAUDE_CODE_OAUTH_TOKEN"];
    expect(evaluateProbe(makeProbeInput(), obs)).toMatchObject({
      exitCode: 1,
      code: "CREDENTIAL_BOUNDARY",
    });
  });

  it.each([
    ["missing metadata", undefined],
    ["not on tmpfs", validRunSdlcClaude({ fsType: "other" })],
    ["mode 0755", validRunSdlcClaude({ mode: 0o755 })],
    ["wrong uid", validRunSdlcClaude({ uid: 0 })],
    ["symlink dir", validRunSdlcClaude({ isSymbolicLink: true })],
    [
      "oauth-token mode 0600",
      validRunSdlcClaude({
        entries: [claudeFileEntry("oauth-token", { mode: 0o600 })],
      }),
    ],
    [
      "oauth-token symlink",
      validRunSdlcClaude({
        entries: [claudeFileEntry("oauth-token", { isFile: false, isSymbolicLink: true, mode: 0o400 })],
      }),
    ],
    [
      "oauth-token oversized (>1 MiB)",
      validRunSdlcClaude({
        entries: [claudeFileEntry("oauth-token", { mode: 0o400, size: 1024 * 1024 + 1 })],
      }),
    ],
    [
      "oauth-token is directory",
      validRunSdlcClaude({
        entries: [claudeDirEntry("oauth-token", { mode: 0o400 })],
      }),
    ],
    [
      "settings.json mode 0644",
      validRunSdlcClaude({
        entries: [claudeFileEntry("settings.json", { mode: 0o644 })],
      }),
    ],
    [
      "settings.json executable bit (0700)",
      validRunSdlcClaude({
        entries: [claudeFileEntry("settings.json", { mode: 0o700 })],
      }),
    ],
    [
      "settings.json mode 0400 (non-token file must be 0600)",
      validRunSdlcClaude({
        entries: [claudeFileEntry("settings.json", { mode: 0o400 })],
      }),
    ],
    [
      "settings.json wrong uid",
      validRunSdlcClaude({
        entries: [claudeFileEntry("settings.json", { uid: 0 })],
      }),
    ],
    [
      "settings.json symlink",
      validRunSdlcClaude({
        entries: [claudeFileEntry("settings.json", { isFile: false, isSymbolicLink: true })],
      }),
    ],
    [
      "settings.json oversized (>1 MiB)",
      validRunSdlcClaude({
        entries: [claudeFileEntry("settings.json", { size: 1024 * 1024 + 1 })],
      }),
    ],
    [
      "settings.json missing size metadata",
      validRunSdlcClaude({
        entries: [{ name: "settings.json", isFile: true, isDirectory: false, isSymbolicLink: false, mode: 0o600, uid: 1001 }],
      }),
    ],
    [
      "settings.json is directory",
      validRunSdlcClaude({
        entries: [claudeDirEntry("settings.json", { mode: 0o600 })],
      }),
    ],
    [
      "keybindings.json executable bit (0700)",
      validRunSdlcClaude({
        entries: [claudeFileEntry("keybindings.json", { mode: 0o700 })],
      }),
    ],
    [
      "orca-agent-view.json oversized (>1 MiB)",
      validRunSdlcClaude({
        entries: [claudeFileEntry("orca-agent-view.json", { size: 1024 * 1024 + 1 })],
      }),
    ],
    [
      "projects as regular file instead of directory",
      validRunSdlcClaude({
        entries: [claudeFileEntry("projects", { mode: 0o700 })],
      }),
    ],
    [
      "projects dir mode 0755",
      validRunSdlcClaude({
        entries: [claudeDirEntry("projects", { mode: 0o755 })],
      }),
    ],
    [
      "projects dir wrong uid",
      validRunSdlcClaude({
        entries: [claudeDirEntry("projects", { uid: 0 })],
      }),
    ],
    [
      "symlinked session dir",
      validRunSdlcClaude({
        entries: [claudeDirEntry("projects", { isDirectory: false, isSymbolicLink: true })],
      }),
    ],
    [
      "unknown subdirectory",
      validRunSdlcClaude({
        entries: [claudeDirEntry("unknown-dir")],
      }),
    ],
    [
      "old .credentials.json present",
      validRunSdlcClaude({
        entries: [claudeFileEntry(".credentials.json")],
      }),
    ],
    [
      "pem file present",
      validRunSdlcClaude({
        entries: [claudeFileEntry("client.pem")],
      }),
    ],
    [
      "non-keybindings key file present",
      validRunSdlcClaude({
        entries: [claudeFileEntry("api-key.json")],
      }),
    ],
    [
      "sk-ant named file present",
      validRunSdlcClaude({
        entries: [claudeFileEntry("sk-ant-oat01.txt")],
      }),
    ],
    [
      "oauth named file other than oauth-token present",
      validRunSdlcClaude({
        entries: [claudeFileEntry("oauth.json")],
      }),
    ],
    [
      "unexpected file in claude dir",
      validRunSdlcClaude({
        entries: [claudeFileEntry("unexpected.txt")],
      }),
    ],
    [
      "duplicate entry name",
      validRunSdlcClaude({
        entries: [claudeFileEntry("settings.json"), claudeFileEntry("settings.json")],
      }),
    ],
    // MUST-1: special mode bits (setuid, setgid, sticky) on dir, 0600 file, 0400 token
    ["dir setuid (04700)", validRunSdlcClaude({ mode: 0o4700 })],
    ["dir setgid (02700)", validRunSdlcClaude({ mode: 0o2700 })],
    ["dir sticky (01700)", validRunSdlcClaude({ mode: 0o1700 })],
    [
      "settings.json setuid (04600)",
      validRunSdlcClaude({
        entries: [claudeFileEntry("settings.json", { mode: 0o4600 })],
      }),
    ],
    [
      "settings.json setgid (02600)",
      validRunSdlcClaude({
        entries: [claudeFileEntry("settings.json", { mode: 0o2600 })],
      }),
    ],
    [
      "settings.json sticky (01600)",
      validRunSdlcClaude({
        entries: [claudeFileEntry("settings.json", { mode: 0o1600 })],
      }),
    ],
    [
      "oauth-token setuid (04400)",
      validRunSdlcClaude({
        entries: [claudeFileEntry("oauth-token", { mode: 0o4400 })],
      }),
    ],
    [
      "oauth-token setgid (02400)",
      validRunSdlcClaude({
        entries: [claudeFileEntry("oauth-token", { mode: 0o2400 })],
      }),
    ],
    [
      "oauth-token sticky (01400)",
      validRunSdlcClaude({
        entries: [claudeFileEntry("oauth-token", { mode: 0o1400 })],
      }),
    ],
    [
      "projects dir setgid (02700)",
      validRunSdlcClaude({
        entries: [claudeDirEntry("projects", { mode: 0o2700 })],
      }),
    ],
    // MUST-2: gid and nlink enforcement
    ["dir wrong gid (0)", validRunSdlcClaude({ gid: 0 })],
    ["dir missing gid", validRunSdlcClaude({ gid: undefined })],
    ["dir nlink < 2", validRunSdlcClaude({ nlink: 1 })],
    ["dir missing nlink", validRunSdlcClaude({ nlink: undefined })],
    [
      "settings.json wrong gid (0)",
      validRunSdlcClaude({
        entries: [claudeFileEntry("settings.json", { gid: 0 })],
      }),
    ],
    [
      "settings.json hard link (nlink 2)",
      validRunSdlcClaude({
        entries: [claudeFileEntry("settings.json", { nlink: 2 })],
      }),
    ],
    [
      "settings.json missing nlink",
      validRunSdlcClaude({
        entries: [claudeFileEntry("settings.json", { nlink: undefined })],
      }),
    ],
    [
      "oauth-token wrong gid (0)",
      validRunSdlcClaude({
        entries: [claudeFileEntry("oauth-token", { mode: 0o400, gid: 0 })],
      }),
    ],
    [
      "oauth-token hard link (nlink 2)",
      validRunSdlcClaude({
        entries: [claudeFileEntry("oauth-token", { mode: 0o400, nlink: 2 })],
      }),
    ],
    [
      "projects dir wrong gid (0)",
      validRunSdlcClaude({
        entries: [claudeDirEntry("projects", { gid: 0 })],
      }),
    ],
    [
      "projects dir nlink < 2",
      validRunSdlcClaude({
        entries: [claudeDirEntry("projects", { nlink: 1 })],
      }),
    ],
    // MUST-3: 64 MiB total size cap and bounded walk limit
    ["totalBytes over 64 MiB", validRunSdlcClaude({ totalBytes: 64 * 1024 * 1024 + 1 })],
    ["totalBytes missing", validRunSdlcClaude({ totalBytes: undefined })],
    ["walkEntries over bound (10001)", validRunSdlcClaude({ walkEntries: 10001 })],
    ["walkTruncated true", validRunSdlcClaude({ walkTruncated: true })],
    ["walkEntries missing", validRunSdlcClaude({ walkEntries: undefined })],
  ])("probe rejects /run/sdlc/claude when %s without leaking entry names", (label, claudeDir) => {
    const r = evaluateProbe(
      makeProbeInput(),
      makeObs(validClaudeCli(), claudeDir, label === "missing metadata"),
    );
    expect(r).toMatchObject({ exitCode: 1, code: "CREDENTIAL_BOUNDARY" });
    expect(JSON.stringify(r)).not.toMatch(/sk-ant-oat01|api-key\.json|client\.pem|\.credentials\.json|unexpected\.txt|oauth\.json/);
  });

  it("probe accepts /run/sdlc/claude at exact 64 MiB totalBytes and 10000 walkEntries bounds", () => {
    const obs = makeObs(
      validClaudeCli(),
      validRunSdlcClaude({
        nlink: 5,
        totalBytes: 64 * 1024 * 1024,
        walkEntries: 10000,
        walkTruncated: false,
      }),
    );
    expect(evaluateProbe(makeProbeInput(), obs)).toMatchObject({
      exitCode: 0,
      credentials: { status: "PASS" },
    });
  });
});

describe("JAM-349 MUST 1 & 2: host cache hardening, download cap, streaming hash, atomic in-container verify", () => {
  it("pins linux-arm64 and linux-x64 with valid SHA-256 checksums", () => {
    expect(claudePlatformForArch("aarch64")).toBe("linux-arm64");
    expect(claudePlatformForArch("x86_64")).toBe("linux-x64");
    expect(() => claudePlatformForArch("riscv64")).toThrow(/unsupported/i);
    for (const platform of ["linux-arm64", "linux-x64"]) {
      expect(CLAUDE_RELEASES[platform].sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(CLAUDE_RELEASES[platform].size).toBeGreaterThan(0);
    }
  });

  it("buildDownloadArgs enforces --max-filesize and TLS without redirects", () => {
    const args = buildDownloadArgs("https://example.invalid/claude", "/tmp/out", 12345);
    expect(args).toContain("--max-filesize");
    expect(args[args.indexOf("--max-filesize") + 1]).toBe("12345");
    expect(args).toContain("=https");
    expect(args).toContain("--tlsv1.2");
    expect(args).not.toContain("-L");
    expect(args).not.toContain("--location");
  });

  it("creates cache dir 0700 and stores cached binary 0600 (not executable on Mac)", async () => {
    const cacheDir = await mkdtemp(join(tmpdir(), "keith-claude-perms-"));
    try {
      const payload = Buffer.from("synthetic-linux-elf-payload");
      const sha256 = createHash("sha256").update(payload).digest("hex");
      const download = vi.fn(async (_url, dest, maxBytes) => {
        expect(maxBytes).toBe(payload.length);
        await writeFile(dest, payload);
      });
      const cachedPath = await ensureCachedClaudeBinary("linux-arm64", {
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
      const dirMode = (await lstat(join(cacheDir, CLAUDE_VERSION, "linux-arm64"))).mode & 0o777;
      const fileMode = (await lstat(cachedPath)).mode & 0o777;
      expect(dirMode).toBe(0o700);
      expect(fileMode).toBe(0o600);
      expect(fileMode & 0o111).toBe(0);
    } finally {
      await rm(cacheDir, { recursive: true, force: true });
    }
  });

  it("reuses checksum-matching cached binary without downloading", async () => {
    const cacheDir = await mkdtemp(join(tmpdir(), "keith-claude-cache-"));
    try {
      const payload = Buffer.from("synthetic-claude-binary-bytes");
      const sha256 = createHash("sha256").update(payload).digest("hex");
      const targetDir = join(cacheDir, CLAUDE_VERSION, "linux-arm64");
      await mkdir(targetDir, { recursive: true, mode: 0o700 });
      const cachedPath = join(targetDir, "claude");
      await writeFile(cachedPath, payload, { mode: 0o600 });
      await chmod(cachedPath, 0o600);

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

  it("fails closed on SHA-256 mismatch and leaves no file in cache", async () => {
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

  it("installKeithClaude stages, verifies sha256sum in-container, chowns flag root:root, and moves atomically (MUST 1, NICE 1)", async () => {
    const calls = [];
    const exec = vi.fn(async (file, args, stdin) => {
      calls.push({ file, args, stdin });
      const cmd = args.join(" ");
      if (args.includes("uname")) return "aarch64\n";
      if (cmd.includes("mktemp -d")) return "/opt/.keith-tools-stage.abc123\n";
      if (cmd.includes("SKIP_CHECK")) return "MISSING\n";
      return "";
    });
    const result = await installKeithClaude({
      profile: profileFor("keith-computer"),
      exec,
      ensureBinary: vi.fn(async () => "/fixture/cache/claude"),
    });
    expect(result).toMatchObject({
      installed: true,
      skippedCopy: false,
      platform: "linux-arm64",
      version: CLAUDE_VERSION,
      binPath: CLAUDE_BIN_PATH,
      binaryPath: CLAUDE_BINARY_PATH,
      flagPath: KEITH_TOOLS_PATH_FLAG,
    });
    const joined = calls.map((c) => `${c.file} ${c.args.join(" ")}`).join("\n");
    expect(joined).toContain("/opt/.keith-tools-stage.abc123/claude");
    expect(joined).toContain("sha256sum");
    expect(joined).toContain(CLAUDE_RELEASES["linux-arm64"].sha256);
    expect(joined).toContain(`mv -f /opt/.keith-tools-stage.abc123/claude ${CLAUDE_BINARY_PATH}`);
    expect(joined).toContain(`chown root:root ${KEITH_TOOLS_PATH_FLAG}`);
    expect(joined).toContain("chown -R root:root /opt/keith-tools");
  });

  it("installKeithClaude skips ~350 MB copy when container already matches pinned version and sha256 (NICE 1)", async () => {
    const ensureBinary = vi.fn();
    const exec = vi.fn(async (_file, args) => {
      if (args.includes("uname")) return "aarch64\n";
      if (args.join(" ").includes("SKIP_CHECK")) return "OK\n";
      return "";
    });
    const result = await installKeithClaude({
      profile: profileFor("keith-computer"),
      exec,
      ensureBinary,
    });
    expect(result).toMatchObject({ installed: true, skippedCopy: true, version: CLAUDE_VERSION });
    expect(ensureBinary).not.toHaveBeenCalled();
  });

  it("installKeithClaude refuses sdlc-computer and authtest-computer", async () => {
    const exec = vi.fn();
    await expect(installKeithClaude({ profile: profileFor("sdlc-computer"), exec })).rejects.toThrow(/keith-computer/i);
    await expect(installKeithClaude({ profile: profileFor("authtest-computer"), exec })).rejects.toThrow(/keith-computer/i);
    expect(exec).not.toHaveBeenCalled();
  });
});

describe("JAM-349 MUST 3: probe enforces claudeCli presence, version pin, parent dirs, no symlinks, flag ownership", () => {
  it("accepts valid detected read-only claudeCli at pinned version", () => {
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
    ["wrong libexecDir", validClaudeCli({ libexecDir: "/tmp/libexec" })],
    ["wrong binaryPath", validClaudeCli({ binaryPath: "/tmp/claude" })],
    ["wrong installDir", validClaudeCli({ installDir: "/tmp" })],
    ["wrong versionPath", validClaudeCli({ versionPath: "/tmp/version" })],
    ["wrong flagPath", validClaudeCli({ flagPath: "/tmp/flag" })],
    ["stale version", validClaudeCli({ version: "2.1.300" })],
    ["missing version", validClaudeCli({ version: null })],
  ])("rejects claudeCli when %s", (_label, cli) => {
    const r = evaluateProbe(makeProbeInput(), makeObs(cli));
    expect(r).toMatchObject({ exitCode: 1, code: "CLAUDE_CLI_BOUNDARY" });
  });
});

describe("JAM-349 MUST 4: auto-updater, telemetry, error reporting, CLAUDE_CONFIG_DIR env; orcad never gets token", () => {
  it("exports KEITH_ORCAD_ENV without CLAUDE_CODE_OAUTH_TOKEN or ANTHROPIC_API_KEY", () => {
    expect(KEITH_ORCAD_ENV).toEqual({
      CLAUDE_CONFIG_DIR: "/run/sdlc/claude",
      DISABLE_AUTOUPDATER: "1",
      DISABLE_TELEMETRY: "1",
      DISABLE_ERROR_REPORTING: "1",
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    });
    expect(KEITH_ORCAD_ENV).not.toHaveProperty("CLAUDE_CODE_OAUTH_TOKEN");
    expect(KEITH_ORCAD_ENV).not.toHaveProperty("ANTHROPIC_API_KEY");
  });

  it("computer-supervisor sets PATH, CLAUDE_CONFIG_DIR, telemetry-off env, and strips CLAUDE_CODE_OAUTH_TOKEN from orcad", async () => {
    const supervisor = await readFile(
      new URL("../bin/lib/computer-supervisor.mjs", import.meta.url),
      "utf8",
    );
    expect(supervisor).toContain("keith-tools-path");
    expect(supervisor).toContain("/opt/keith-tools/bin");
    expect(supervisor).toContain("CLAUDE_CONFIG_DIR");
    expect(supervisor).toContain("/run/sdlc/claude");
    expect(supervisor).toContain("DISABLE_AUTOUPDATER");
    expect(supervisor).toContain("DISABLE_TELEMETRY");
    expect(supervisor).toContain("DISABLE_ERROR_REPORTING");
    expect(supervisor).toContain("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC");
    expect(supervisor).toContain("delete orcadEnv.CLAUDE_CODE_OAUTH_TOKEN");
    expect(supervisor).toContain("delete orcadEnv.ANTHROPIC_API_KEY");
  });

  it("keith-observe skips CLAUDE_CODE_OAUTH_TOKEN only for /opt/keith-tools/libexec/claude and reads /run/sdlc/claude/oauth-token", async () => {
    const observe = await readFile(
      new URL("../bin/lib/keith-observe.mjs", import.meta.url),
      "utf8",
    );
    expect(observe).toContain("/run/sdlc/claude/oauth-token");
    expect(observe).toContain("/opt/keith-tools/libexec/claude");
    expect(observe).toContain("lstatSync");
    expect(observe).toContain("observeRunSdlcClaude");
    expect(observe).toContain("claudeCli,");
    // NICE-1: meta() uses lstatSync (not statSync)
    const metaFn = observe.slice(
      observe.indexOf("const meta ="),
      observe.indexOf("const read ="),
    );
    expect(metaFn).toContain("fs.lstatSync(path)");
    expect(metaFn).not.toContain("fs.statSync(path)");
    // MUST-1: preserve special mode bits (& 0o7777) in both auth and claude observers
    const authObserver = observe.slice(
      observe.indexOf("const observeRunSdlcAuth ="),
      observe.indexOf("function observeRunSdlcClaude()"),
    );
    expect(authObserver).toContain("st.mode & 0o7777");
    expect(authObserver).toContain("est.mode & 0o7777");
    expect(authObserver).not.toMatch(/mode & 0o777\b/);
    const claudeObserver = observe.slice(
      observe.indexOf("function observeRunSdlcClaude()"),
      observe.indexOf("function observeClaudeCli()"),
    );
    expect(claudeObserver).toContain("st.mode & 0o7777");
    expect(claudeObserver).toContain("est.mode & 0o7777");
    expect(claudeObserver).not.toMatch(/mode & 0o777\b/);
    // MUST-2: emit gid and nlink
    expect(claudeObserver).toContain("gid: st.gid");
    expect(claudeObserver).toContain("nlink: st.nlink");
    expect(claudeObserver).toContain("gid: est.gid");
    expect(claudeObserver).toContain("nlink: est.nlink");
    // MUST-3: emit bounded totalBytes / walkEntries / walkTruncated without reading contents
    expect(claudeObserver).toContain("isDirectory: est.isDirectory()");
    expect(claudeObserver).toContain("size: est.size");
    expect(claudeObserver).toContain("totalBytes");
    expect(claudeObserver).toContain("walkEntries");
    expect(claudeObserver).toContain("walkTruncated");
    expect(claudeObserver).not.toContain("readFileSync");
  });

  it("readKeithClaudeStatus surfaces errors instead of silently swallowing them (NICE 4)", async () => {
    const exec = vi.fn(async () => {
      throw new Error("docker exec failed");
    });
    await expect(readKeithClaudeStatus(profileFor("keith-computer"), { exec })).rejects.toThrow();
  });

  it("egress allowlist remains the exact six approved hosts", () => {
    expect(allowedHosts({})).toEqual(EXPECTED_HOSTS);
    expect(allowedHosts({})).not.toContain("registry.npmjs.org");
    expect(allowedHosts({})).not.toContain("downloads.claude.ai");
  });
});
