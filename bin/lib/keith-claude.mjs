// Host-side, keith-computer-only installer for a version-pinned, SHA-256-verified
// Claude Code CLI binary (JAM-349, item 104).
// Installs into a root-owned read-only path (/opt/keith-tools) from a Mac host build cache.
// Setup-token design: wrapper reads /run/sdlc/claude/oauth-token (0400, uid 1001, tmpfs)
// into CLAUDE_CODE_OAUTH_TOKEN ONLY for the exec'd claude child process (never orcad,
// supervisor, settings files, logs, or argv).
// Never touches image.lock, sdlc-computer, authtest-computer, egress allowlist, or credentials.
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { chmod, lstat, mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { runProcess as run } from "../../src/commands/recipe.js";

export const CLAUDE_VERSION = "2.1.355";
export const CLAUDE_MANIFEST_SHA256 =
  "88e9186ee342ce39770241ec698eaeaf13abe579e1c558c40babab834dbb7663";
export const CLAUDE_COMMIT = "19164ba72eec79de40fc30ae8e6ecc23bb2584a9";
export const CLAUDE_BUILD_DATE = "2026-12-22T02:55:04Z";

export const CLAUDE_INSTALL_DIR = "/opt/keith-tools";
export const CLAUDE_BIN_DIR = "/opt/keith-tools/bin";
export const CLAUDE_LIBEXEC_DIR = "/opt/keith-tools/libexec";
export const CLAUDE_BIN_PATH = "/opt/keith-tools/bin/claude";
export const CLAUDE_BINARY_PATH = "/opt/keith-tools/libexec/claude";
export const CLAUDE_VERSION_PATH = "/opt/keith-tools/version";
export const KEITH_TOOLS_PATH_FLAG = "/opt/sdlc-orca/keith-tools-path";
export const CLAUDE_CONFIG_DIR_PATH = "/run/sdlc/claude";
export const CLAUDE_OAUTH_TOKEN_FILE = "/run/sdlc/claude/oauth-token";

// Verified against Claude Code docs: disables auto-updater, telemetry, error reporting,
// and non-essential traffic, and keeps config/sessions/transcripts on tmpfs.
// Never contains CLAUDE_CODE_OAUTH_TOKEN or ANTHROPIC_API_KEY.
export const KEITH_ORCAD_ENV = Object.freeze({
  CLAUDE_CONFIG_DIR: CLAUDE_CONFIG_DIR_PATH,
  DISABLE_AUTOUPDATER: "1",
  DISABLE_TELEMETRY: "1",
  DISABLE_ERROR_REPORTING: "1",
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
});

// Verified against https://downloads.claude.ai/claude-code-releases/2.1.355/manifest.json
export const CLAUDE_RELEASES = Object.freeze({
  "linux-arm64": Object.freeze({
    url: `https://downloads.claude.ai/claude-code-releases/${CLAUDE_VERSION}/linux-arm64/claude`,
    sha256: "9122e782be1afe2477fc686d38ef821670a92d5a9ae1b7a24835bf924b4d9947",
    size: 350545480,
  }),
  "linux-x64": Object.freeze({
    url: `https://downloads.claude.ai/claude-code-releases/${CLAUDE_VERSION}/linux-x64/claude`,
    sha256: "74c5538dddbdbacc701f55ada9b49f5b28790929678fcefe7e2e0c0331e48eb2",
    size: 326361776,
  }),
});

export function claudePlatformForArch(arch) {
  const value = String(arch || "").trim();
  if (value === "aarch64" || value === "arm64") return "linux-arm64";
  if (value === "x86_64" || value === "x64" || value === "amd64") return "linux-x64";
  throw new Error(`Unsupported container architecture for Claude CLI: ${value}`);
}

export function defaultCacheRoot(env = process.env) {
  return join(env.XDG_CACHE_HOME || join(homedir(), ".cache"), "sdlc/claude");
}

/**
 * POSIX launcher installed at /opt/keith-tools/bin/claude (root:root, 0755).
 * Reads /run/sdlc/claude/oauth-token into CLAUDE_CODE_OAUTH_TOKEN ONLY for the
 * exec'd claude child process. Never exported to orcad/supervisor, never in argv/logs.
 */
export function buildClaudeWrapperScript() {
  return [
    "#!/bin/sh",
    "# keith-computer read-only Claude CLI launcher (JAM-349).",
    "# Injects setup-token via CLAUDE_CODE_OAUTH_TOKEN only for this child process.",
    "set -eu",
    `export CLAUDE_CONFIG_DIR=${CLAUDE_CONFIG_DIR_PATH}`,
    "export DISABLE_AUTOUPDATER=1",
    "export DISABLE_TELEMETRY=1",
    "export DISABLE_ERROR_REPORTING=1",
    "export CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1",
    `if [ -r ${CLAUDE_OAUTH_TOKEN_FILE} ]; then`,
    `  CLAUDE_CODE_OAUTH_TOKEN=$(cat ${CLAUDE_OAUTH_TOKEN_FILE})`,
    "  export CLAUDE_CODE_OAUTH_TOKEN",
    "fi",
    `exec ${CLAUDE_BINARY_PATH} "$@"`,
    "",
  ].join("\n");
}

/** Strict curl argv: HTTPS TLS 1.2+, no redirects, bounded by --max-filesize. */
export function buildDownloadArgs(url, dest, maxBytes) {
  return [
    "--fail",
    "--silent",
    "--show-error",
    "--proto",
    "=https",
    "--tlsv1.2",
    "--max-filesize",
    String(maxBytes),
    "-o",
    dest,
    url,
  ];
}

async function defaultDownload(url, dest, maxBytes) {
  await run("/usr/bin/curl", buildDownloadArgs(url, dest, maxBytes));
}

async function sha256File(path) {
  const hash = createHash("sha256");
  const stream = createReadStream(path);
  for await (const chunk of stream) hash.update(chunk);
  return hash.digest("hex");
}

async function verifyRegularFile(path, release, platform) {
  const st = await lstat(path);
  if (st.isSymbolicLink() || !st.isFile()) {
    throw new Error(`Claude CLI artifact for ${platform} is not a regular file`);
  }
  if (st.size !== release.size) {
    throw new Error(
      `Claude CLI size mismatch for ${platform}: expected ${release.size}, got ${st.size}`,
    );
  }
  const actual = await sha256File(path);
  if (actual !== release.sha256) {
    throw new Error(
      `Claude CLI checksum mismatch for ${platform}: expected ${release.sha256}, got ${actual}`,
    );
  }
}

/**
 * Ensure the pinned Claude CLI binary is present in the Mac host build cache (dir 0700,
 * file 0600 — never executable on Mac), verified via lstat + streaming SHA-256 without
 * buffering the ~350 MB binary in memory or following symlinks.
 */
export async function ensureCachedClaudeBinary(
  platform,
  {
    cacheRoot = defaultCacheRoot(),
    download = defaultDownload,
    releases = CLAUDE_RELEASES,
    version = CLAUDE_VERSION,
  } = {},
) {
  const release = releases[platform];
  if (!release) throw new Error(`Unsupported Claude CLI platform: ${platform}`);
  const dir = join(cacheRoot, version, platform);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700);
  const cachedPath = join(dir, "claude");
  try {
    await verifyRegularFile(cachedPath, release, platform);
    await chmod(cachedPath, 0o600);
    return cachedPath;
  } catch (err) {
    if (err?.code !== "ENOENT") {
      // Remove tampered/corrupt/symlinked cache entry before re-downloading.
      await rm(cachedPath, { force: true });
    }
  }

  const stage = await mkdtemp(join(dir, ".stage-"));
  const tmpFile = join(stage, "claude");
  try {
    await download(release.url, tmpFile, release.size);
    await verifyRegularFile(tmpFile, release, platform);
    await chmod(tmpFile, 0o600);
    await rename(tmpFile, cachedPath);
    return cachedPath;
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

/**
 * Install the pinned, verified Claude CLI into keith-computer's root-owned /opt/keith-tools
 * and write the keith-only /opt/sdlc-orca/keith-tools-path flag.
 * Skips the ~350 MB copy when the container already matches the pinned version & SHA-256.
 * Eliminates host verify -> docker cp TOCTOU by staging in a root-only 0700 dir and
 * re-verifying size + sha256sum inside the container before atomic mv.
 */
export async function installKeithClaude({
  profile,
  exec = run,
  ensureBinary = ensureCachedClaudeBinary,
  releases = CLAUDE_RELEASES,
  version = CLAUDE_VERSION,
} = {}) {
  if (!profile || profile.kind !== "keith") {
    throw new Error("Refusing to install Claude CLI outside keith-computer");
  }
  const arch = (await exec("docker", ["exec", profile.container, "uname", "-m"])).trim();
  const platform = claudePlatformForArch(arch);
  const release = releases[platform];
  if (!release) throw new Error(`Unsupported Claude CLI platform: ${platform}`);
  const sh = (script, input) =>
    exec("docker", ["exec", "-i", profile.container, "sh", "-c", script, "sh"], input);

  // Skip ~350 MB copy when the container already holds the exact pinned, root-owned binary.
  const skipCheck = (
    await sh(
      [
        "# SKIP_CHECK",
        "set -u",
        `test -f ${CLAUDE_VERSION_PATH} && ! test -L ${CLAUDE_VERSION_PATH} || { echo MISSING; exit 0; }`,
        `test "$(cat ${CLAUDE_VERSION_PATH})" = "${version}" || { echo MISSING; exit 0; }`,
        `test -f ${CLAUDE_BINARY_PATH} && ! test -L ${CLAUDE_BINARY_PATH} || { echo MISSING; exit 0; }`,
        `test "$(stat -c %s ${CLAUDE_BINARY_PATH})" = "${release.size}" || { echo MISSING; exit 0; }`,
        `echo "${release.sha256}  ${CLAUDE_BINARY_PATH}" | sha256sum -c - >/dev/null 2>&1 || { echo MISSING; exit 0; }`,
        "echo OK",
      ].join("; "),
    )
  ).trim();

  if (skipCheck === "OK") {
    await sh(`set -eu; cat >${CLAUDE_BIN_PATH}`, buildClaudeWrapperScript());
    await sh(
      [
        "set -eu",
        `chown -R root:root ${CLAUDE_INSTALL_DIR}`,
        `chmod 755 ${CLAUDE_INSTALL_DIR} ${CLAUDE_BIN_DIR} ${CLAUDE_LIBEXEC_DIR} ${CLAUDE_BINARY_PATH} ${CLAUDE_BIN_PATH}`,
        `chmod 644 ${CLAUDE_VERSION_PATH}`,
        `: >${KEITH_TOOLS_PATH_FLAG}`,
        `chown root:root ${KEITH_TOOLS_PATH_FLAG}`,
        `chmod 644 ${KEITH_TOOLS_PATH_FLAG}`,
      ].join("; "),
    );
    return {
      installed: true,
      skippedCopy: true,
      platform,
      version,
      installDir: CLAUDE_INSTALL_DIR,
      binDir: CLAUDE_BIN_DIR,
      libexecDir: CLAUDE_LIBEXEC_DIR,
      binPath: CLAUDE_BIN_PATH,
      binaryPath: CLAUDE_BINARY_PATH,
      versionPath: CLAUDE_VERSION_PATH,
      flagPath: KEITH_TOOLS_PATH_FLAG,
      readOnlyForAgent: true,
    };
  }

  const cachedBinary = await ensureBinary(platform);
  const stageDir = (await sh("set -eu; umask 077; mktemp -d /opt/.keith-tools-stage.XXXXXX")).trim();
  if (!stageDir.startsWith("/opt/.keith-tools-stage.")) {
    throw new Error("Unexpected staging directory returned by container");
  }
  try {
    await exec("docker", ["cp", cachedBinary, `${profile.container}:${stageDir}/claude`]);
    await sh(
      [
        "set -eu",
        `test -f ${stageDir}/claude && ! test -L ${stageDir}/claude`,
        `test "$(stat -c %s ${stageDir}/claude)" = "${release.size}"`,
        `echo "${release.sha256}  ${stageDir}/claude" | sha256sum -c - >/dev/null`,
        `mkdir -p ${CLAUDE_INSTALL_DIR} ${CLAUDE_BIN_DIR} ${CLAUDE_LIBEXEC_DIR}`,
        `chown root:root ${stageDir}/claude`,
        `chmod 755 ${stageDir}/claude`,
        `mv -f ${stageDir}/claude ${CLAUDE_BINARY_PATH}`,
      ].join("; "),
    );
    await sh(`set -eu; cat >${CLAUDE_BIN_PATH}`, buildClaudeWrapperScript());
    await sh(`set -eu; cat >${CLAUDE_VERSION_PATH}`, `${version}\n`);
    await sh(
      [
        "set -eu",
        `chown -R root:root ${CLAUDE_INSTALL_DIR}`,
        `chmod 755 ${CLAUDE_INSTALL_DIR} ${CLAUDE_BIN_DIR} ${CLAUDE_LIBEXEC_DIR} ${CLAUDE_BINARY_PATH} ${CLAUDE_BIN_PATH}`,
        `chmod 644 ${CLAUDE_VERSION_PATH}`,
        `: >${KEITH_TOOLS_PATH_FLAG}`,
        `chown root:root ${KEITH_TOOLS_PATH_FLAG}`,
        `chmod 644 ${KEITH_TOOLS_PATH_FLAG}`,
      ].join("; "),
    );
  } finally {
    await sh(`rm -rf ${stageDir}`).catch(() => {});
  }

  return {
    installed: true,
    skippedCopy: false,
    platform,
    version,
    installDir: CLAUDE_INSTALL_DIR,
    binDir: CLAUDE_BIN_DIR,
    libexecDir: CLAUDE_LIBEXEC_DIR,
    binPath: CLAUDE_BIN_PATH,
    binaryPath: CLAUDE_BINARY_PATH,
    versionPath: CLAUDE_VERSION_PATH,
    flagPath: KEITH_TOOLS_PATH_FLAG,
    readOnlyForAgent: true,
  };
}

/**
 * Read read-only Claude CLI metadata from a running keith-computer container.
 * Uses lstatSync (rejects symlinks) across every directory and file in the chain.
 * Never reads /run/sdlc/claude/oauth-token or any secret value.
 */
export async function readKeithClaudeStatus(profile, { exec = run } = {}) {
  if (!profile || profile.kind !== "keith") return undefined;
  const script = [
    "const fs = require('node:fs');",
    `const installDir = ${JSON.stringify(CLAUDE_INSTALL_DIR)};`,
    `const binDir = ${JSON.stringify(CLAUDE_BIN_DIR)};`,
    `const libexecDir = ${JSON.stringify(CLAUDE_LIBEXEC_DIR)};`,
    `const binPath = ${JSON.stringify(CLAUDE_BIN_PATH)};`,
    `const binaryPath = ${JSON.stringify(CLAUDE_BINARY_PATH)};`,
    `const versionPath = ${JSON.stringify(CLAUDE_VERSION_PATH)};`,
    `const flagPath = ${JSON.stringify(KEITH_TOOLS_PATH_FLAG)};`,
    "const ro = (p) => { try { const s = fs.lstatSync(p); return !s.isSymbolicLink() && s.uid === 0 && (s.mode & 0o022) === 0; } catch { return false; } };",
    "const isFile = (p) => { try { const s = fs.lstatSync(p); return !s.isSymbolicLink() && s.isFile(); } catch { return false; } };",
    "const installed = isFile(binPath) && isFile(binaryPath) && isFile(versionPath);",
    "const readOnlyForAgent = installed && ro(installDir) && ro(binDir) && ro(libexecDir) && ro(binPath) && ro(binaryPath) && ro(versionPath);",
    "let ownerUid = null; try { ownerUid = fs.lstatSync(binPath).uid; } catch {}",
    "let version = null; try { version = fs.readFileSync(versionPath, 'utf8').trim() || null; } catch {}",
    "const onOrcadPath = ro(flagPath);",
    `const detected = installed && readOnlyForAgent && onOrcadPath && version === ${JSON.stringify(CLAUDE_VERSION)};`,
    "console.log(JSON.stringify({ installed, detected, path: binPath, binDir, libexecDir, binaryPath, installDir, versionPath, flagPath, ownerUid, readOnlyForAgent, onOrcadPath, version }));",
  ].join(" ");
  const out = await exec("docker", ["exec", "--user", "agent", profile.container, "node", "-e", script]);
  return JSON.parse(out);
}
