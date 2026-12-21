#!/usr/bin/env node
// JAM-349: Keep Keith's Orca account credential in tmpfs (/run/sdlc/auth/credential)
// behind a symlink from account-session.json.enc.
// Run via `docker exec --user agent` or in a terminal inside keith-computer.
// Prints names, paths, filesystem type and modes only — never file contents.
import { execFile } from "node:child_process";
import * as fsp from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export const DEFAULT_AUTH_DIR = "/run/sdlc/auth";
export const DEFAULT_TARGET = "/run/sdlc/auth/credential";
export const DEFAULT_CREDENTIAL_NAME = "account-session.json.enc";

export const defaultSourcePath = (userData) =>
  join(
    userData || join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "orca"),
    "profiles",
    "local-default",
    DEFAULT_CREDENTIAL_NAME,
  );

const octal = (mode) => `0${(mode & 0o777).toString(8)}`;

async function defaultStatFsType(path) {
  const { stdout } = await execFileAsync("stat", ["-f", "-c", "%T", path], {
    encoding: "utf8",
  });
  return stdout.trim();
}

async function exists(fs, path) {
  try {
    await fs.lstat(path);
    return true;
  } catch (err) {
    if (err?.code === "ENOENT") return false;
    throw err;
  }
}

async function requireTmpfs(path, { fs, statFsType }) {
  const checkPath = (await exists(fs, path)) ? path : dirname(path);
  const fsType = String((await statFsType(checkPath)) || "").trim().toLowerCase();
  if (fsType !== "tmpfs") {
    throw new Error(`Refusing: ${checkPath} is on '${fsType || "unknown"}', expected tmpfs`);
  }
  return fsType;
}

/**
 * Recreate the auth tmpfs directory (0700) after a container restart without creating
 * any credential file. Safe to run repeatedly.
 */
export async function ensureAuthDir(
  {
    source,
    authDir = DEFAULT_AUTH_DIR,
    target = join(authDir, "credential"),
  } = {},
  { fs = fsp, statFsType = defaultStatFsType } = {},
) {
  await requireTmpfs(authDir, { fs, statFsType });
  await fs.mkdir(authDir, { recursive: true, mode: 0o700 });
  await fs.chmod(authDir, 0o700);
  const fsType = await requireTmpfs(authDir, { fs, statFsType });
  const dirStat = await fs.stat(authDir);
  if (!dirStat.isDirectory() || (dirStat.mode & 0o777) !== 0o700) {
    throw new Error(`Auth dir verification failed: ${authDir} must be a 0700 directory`);
  }
  const targetExists = await exists(fs, target);
  let symlinkOk = null;
  if (source) {
    try {
      const st = await fs.lstat(source);
      symlinkOk = st.isSymbolicLink() && (await fs.readlink(source)) === target;
    } catch (err) {
      if (err?.code === "ENOENT") symlinkOk = false;
      else throw err;
    }
  }
  return {
    ok: true,
    mode: "ensure",
    authDir,
    authDirMode: octal(dirStat.mode),
    fsType,
    target,
    targetExists,
    ...(source ? { source, symlinkOk } : {}),
  };
}

/**
 * Move account-session.json.enc into /run/sdlc/auth/credential (dir 0700, file 0600,
 * tmpfs verified via stat -f) and replace the original path with a symlink.
 * Idempotent. Never prints or returns file contents.
 */
export async function moveAuthToTmpfs(
  {
    source = defaultSourcePath(),
    authDir = DEFAULT_AUTH_DIR,
    target = join(authDir, "credential"),
  } = {},
  { fs = fsp, statFsType = defaultStatFsType } = {},
) {
  await requireTmpfs(authDir, { fs, statFsType });
  await fs.mkdir(authDir, { recursive: true, mode: 0o700 });
  await fs.chmod(authDir, 0o700);
  const fsType = await requireTmpfs(authDir, { fs, statFsType });

  let srcStat;
  try {
    srcStat = await fs.lstat(source);
  } catch (err) {
    if (err?.code === "ENOENT") {
      throw new Error(`Credential file not found at ${source}; sign in first`);
    }
    throw err;
  }

  let alreadyLinked = false;
  if (srcStat.isSymbolicLink()) {
    const linkTarget = await fs.readlink(source);
    if (linkTarget !== target) {
      throw new Error(`Refusing: ${source} is a symlink pointing to unexpected target ${linkTarget}`);
    }
    alreadyLinked = true;
    if (await exists(fs, target)) {
      await fs.chmod(target, 0o600);
    }
  } else if (srcStat.isFile()) {
    // Copy raw bytes to a temp file in tmpfs first so the source is untouched on failure.
    const tmpTarget = join(authDir, `.credential.tmp.${process.pid}`);
    const bytes = await fs.readFile(source);
    await fs.writeFile(tmpTarget, bytes, { mode: 0o600 });
    await fs.chmod(tmpTarget, 0o600);
    await fs.rename(tmpTarget, target);
    await fs.unlink(source);
    await fs.symlink(target, source);
  } else {
    throw new Error(`Refusing: ${source} is not a regular file or symlink`);
  }

  // Verify final state (metadata only).
  const finalDir = await fs.stat(authDir);
  if (!finalDir.isDirectory() || (finalDir.mode & 0o777) !== 0o700) {
    throw new Error(`Verification failed: ${authDir} must be mode 0700`);
  }
  const finalLink = await fs.lstat(source);
  if (!finalLink.isSymbolicLink() || (await fs.readlink(source)) !== target) {
    throw new Error(`Verification failed: ${source} must be a symlink to ${target}`);
  }
  const targetExists = await exists(fs, target);
  let targetMode = null;
  if (targetExists) {
    const finalTarget = await fs.stat(target);
    if (!finalTarget.isFile() || (finalTarget.mode & 0o777) !== 0o600) {
      throw new Error(`Verification failed: ${target} must be a 0600 regular file`);
    }
    targetMode = octal(finalTarget.mode);
  }

  return {
    ok: true,
    mode: "migrate",
    alreadyLinked,
    authDir,
    authDirMode: octal(finalDir.mode),
    fsType,
    source,
    symlinkTarget: target,
    target,
    targetExists,
    targetMode,
  };
}

function parseArgs(argv) {
  const opts = { ensure: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--ensure") opts.ensure = true;
    else if (a === "--source" && argv[i + 1]) opts.source = argv[++i];
    else if (a === "--user-data" && argv[i + 1]) opts.userData = argv[++i];
    else if (a === "--auth-dir" && argv[i + 1]) opts.authDir = argv[++i];
    else if (a === "--target" && argv[i + 1]) opts.target = argv[++i];
    else throw new Error(`Usage: keith-auth-tmpfs.mjs [--ensure] [--source PATH | --user-data PATH] [--auth-dir PATH] [--target PATH]`);
  }
  if (!opts.source && opts.userData) opts.source = defaultSourcePath(opts.userData);
  if (!opts.source && !opts.ensure) opts.source = defaultSourcePath();
  if (!opts.target) opts.target = join(opts.authDir || DEFAULT_AUTH_DIR, "credential");
  return opts;
}

export async function main(argv = process.argv.slice(2)) {
  const opts = parseArgs(argv);
  const result = opts.ensure
    ? await ensureAuthDir(opts)
    : await moveAuthToTmpfs(opts);
  console.log(JSON.stringify(result));
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err.message);
    process.exitCode = 1;
  });
}
