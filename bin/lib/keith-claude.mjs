// Host-side, keith-computer-only installer for a version-pinned, SHA-256-verified
// Claude Code CLI binary (JAM-349, item 104).
// Installs into a root-owned read-only path (/opt/keith-tools) from a Mac host build cache.
// Never touches image.lock, sdlc-computer, authtest-computer, egress allowlist, or credentials.
import { createHash } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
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
export const CLAUDE_SETTINGS_PATH = "/opt/keith-tools/claude-settings.json";
export const CLAUDE_VERSION_PATH = "/opt/keith-tools/version";
export const KEITH_TOOLS_PATH_FLAG = "/opt/sdlc-orca/keith-tools-path";
export const CLAUDE_CREDENTIAL_FILE = "/run/sdlc/claude-credential";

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
 * Immutable root-owned settings JSON passed via --settings by the wrapper.
 * Consumes /run/sdlc/claude-credential in memory via apiKeyHelper: never env, never logs, never disk.
 */
export function buildClaudeSettingsJson() {
  return `${JSON.stringify({ apiKeyHelper: `/bin/cat ${CLAUDE_CREDENTIAL_FILE}` })}\n`;
}

/**
 * POSIX launcher installed at /opt/keith-tools/bin/claude (root:root, 0755).
 * Never exports credential env vars, never logs or prints credential material.
 */
export function buildClaudeWrapperScript() {
  return [
    "#!/bin/sh",
    "# keith-computer read-only Claude CLI launcher (JAM-349).",
    "# Loads credential in memory via apiKeyHelper; never sets env vars or writes to disk.",
    `exec ${CLAUDE_BINARY_PATH} --settings ${CLAUDE_SETTINGS_PATH} "$@"`,
    "",
  ].join("\n");
}

const sha256Of = (bytes) => createHash("sha256").update(bytes).digest("hex");

async function defaultDownload(url, dest) {
  await run("/usr/bin/curl", [
    "--fail",
    "--silent",
    "--show-error",
    "--proto",
    "=https",
    "--tlsv1.2",
    "-o",
    dest,
    url,
  ]);
}

function verifyArtifact(bytes, release, platform) {
  if (bytes.length !== release.size) {
    throw new Error(
      `Claude CLI size mismatch for ${platform}: expected ${release.size}, got ${bytes.length}`,
    );
  }
  const actual = sha256Of(bytes);
  if (actual !== release.sha256) {
    throw new Error(
      `Claude CLI checksum mismatch for ${platform}: expected ${release.sha256}, got ${actual}`,
    );
  }
}

/**
 * Ensure the pinned Claude CLI binary is present in the Mac host build cache and
 * matches the pinned byte size and SHA-256 checksum. Never runs inside the container.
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
  const cachedPath = join(dir, "claude");
  try {
    const existing = await readFile(cachedPath);
    if (existing.length === release.size && sha256Of(existing) === release.sha256) {
      return cachedPath;
    }
  } catch (err) {
    if (err?.code !== "ENOENT") throw err;
  }

  await mkdir(dir, { recursive: true, mode: 0o755 });
  const stage = await mkdtemp(join(tmpdir(), "keith-claude-"));
  const tmpFile = join(stage, "claude");
  try {
    await download(release.url, tmpFile);
    const bytes = await readFile(tmpFile);
    verifyArtifact(bytes, release, platform);
    const destTmp = `${cachedPath}.tmp.${process.pid}`;
    await writeFile(destTmp, bytes, { mode: 0o755 });
    await chmod(destTmp, 0o755);
    await rename(destTmp, cachedPath);
    return cachedPath;
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

/**
 * Install the pinned, verified Claude CLI into keith-computer's root-owned /opt/keith-tools
 * and write the keith-only /opt/sdlc-orca/keith-tools-path flag.
 * Refuses any profile other than keith-computer.
 */
export async function installKeithClaude({
  profile,
  exec = run,
  ensureBinary = ensureCachedClaudeBinary,
  version = CLAUDE_VERSION,
} = {}) {
  if (!profile || profile.kind !== "keith") {
    throw new Error("Refusing to install Claude CLI outside keith-computer");
  }
  const arch = (await exec("docker", ["exec", profile.container, "uname", "-m"])).trim();
  const platform = claudePlatformForArch(arch);
  const cachedBinary = await ensureBinary(platform);
  const sh = (script, input) =>
    exec("docker", ["exec", "-i", profile.container, "sh", "-c", script, "sh"], input);

  await exec("docker", [
    "exec",
    profile.container,
    "mkdir",
    "-p",
    CLAUDE_INSTALL_DIR,
    CLAUDE_BIN_DIR,
    CLAUDE_LIBEXEC_DIR,
  ]);
  await exec("docker", [
    "cp",
    cachedBinary,
    `${profile.container}:${CLAUDE_BINARY_PATH}`,
  ]);
  await sh(`set -eu; cat >${CLAUDE_SETTINGS_PATH}`, buildClaudeSettingsJson());
  await sh(`set -eu; cat >${CLAUDE_BIN_PATH}`, buildClaudeWrapperScript());
  await sh(`set -eu; cat >${CLAUDE_VERSION_PATH}`, `${version}\n`);
  await sh(
    [
      "set -eu",
      `chown -R root:root ${CLAUDE_INSTALL_DIR}`,
      `chmod 755 ${CLAUDE_INSTALL_DIR} ${CLAUDE_BIN_DIR} ${CLAUDE_LIBEXEC_DIR} ${CLAUDE_BINARY_PATH} ${CLAUDE_BIN_PATH}`,
      `chmod 644 ${CLAUDE_SETTINGS_PATH} ${CLAUDE_VERSION_PATH}`,
      `: >${KEITH_TOOLS_PATH_FLAG}`,
      `chmod 644 ${KEITH_TOOLS_PATH_FLAG}`,
    ].join("; "),
  );

  return {
    installed: true,
    platform,
    version,
    installDir: CLAUDE_INSTALL_DIR,
    binDir: CLAUDE_BIN_DIR,
    binPath: CLAUDE_BIN_PATH,
    binaryPath: CLAUDE_BINARY_PATH,
    settingsPath: CLAUDE_SETTINGS_PATH,
    flagPath: KEITH_TOOLS_PATH_FLAG,
    readOnlyForAgent: true,
  };
}

/**
 * Read read-only Claude CLI metadata from a running keith-computer container.
 * Never reads /run/sdlc/claude-credential or any secret value.
 */
export async function readKeithClaudeStatus(profile, { exec = run } = {}) {
  if (!profile || profile.kind !== "keith") return undefined;
  const script = [
    "const fs = require('node:fs');",
    `const binDir = ${JSON.stringify(CLAUDE_BIN_DIR)};`,
    `const binPath = ${JSON.stringify(CLAUDE_BIN_PATH)};`,
    `const binaryPath = ${JSON.stringify(CLAUDE_BINARY_PATH)};`,
    `const settingsPath = ${JSON.stringify(CLAUDE_SETTINGS_PATH)};`,
    `const versionPath = ${JSON.stringify(CLAUDE_VERSION_PATH)};`,
    `const flagPath = ${JSON.stringify(KEITH_TOOLS_PATH_FLAG)};`,
    "const ro = (p) => { try { const s = fs.statSync(p); return s.uid === 0 && (s.mode & 0o022) === 0; } catch { return false; } };",
    "const installed = fs.existsSync(binPath) && fs.existsSync(binaryPath) && fs.existsSync(settingsPath);",
    "const readOnlyForAgent = installed && ro(binDir) && ro(binPath) && ro(binaryPath) && ro(settingsPath);",
    "let ownerUid = null; try { ownerUid = fs.statSync(binPath).uid; } catch {}",
    "let version = null; try { version = fs.readFileSync(versionPath, 'utf8').trim() || null; } catch {}",
    "const onOrcadPath = fs.existsSync(flagPath);",
    "const detected = installed && readOnlyForAgent && onOrcadPath;",
    "console.log(JSON.stringify({ installed, detected, path: binPath, binDir, binaryPath, settingsPath, ownerUid, readOnlyForAgent, onOrcadPath, version }));",
  ].join(" ");
  const out = await exec("docker", ["exec", "--user", "agent", profile.container, "node", "-e", script]);
  return JSON.parse(out);
}
