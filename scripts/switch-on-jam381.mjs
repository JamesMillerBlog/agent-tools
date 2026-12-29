// @ts-check
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SLICE_PATCHES = Object.freeze({
  a: "patches/jam381-slice-a/image.patch",
});

/**
 * Preview or apply a prepared JAM-381 patch on the host working tree.
 * Defaults to preview-only and refuses to run inside a container.
 * @param {{
 *   cwd?: string,
 *   patchPath?: string,
 *   expectedSha256?: string,
 *   apply?: boolean,
 *   insideContainer?: boolean,
 * }} [opts]
 */
export async function runSwitchOn({
  cwd = process.cwd(),
  patchPath,
  expectedSha256,
  apply = false,
  insideContainer,
} = {}) {
  const inContainer =
    insideContainer !== undefined
      ? Boolean(insideContainer)
      : existsSync("/.dockerenv") || process.env.SDLC_CONTAINER === "1";

  if (inContainer) {
    return {
      ok: false,
      code: "CONTAINER_REFUSED",
      message: "Refusing to run switch-on inside a container; run on host.",
    };
  }

  const resolvedPatch = patchPath ? resolve(cwd, patchPath) : resolve(cwd, SLICE_PATCHES.a);
  if (!existsSync(resolvedPatch)) {
    return {
      ok: false,
      code: "PATCH_MISSING",
      patchPath: resolvedPatch,
      message: `Patch not found: ${resolvedPatch}`,
    };
  }

  const sha256 = createHash("sha256").update(readFileSync(resolvedPatch)).digest("hex");
  if (expectedSha256 !== undefined && sha256 !== expectedSha256.toLowerCase()) {
    return {
      ok: false,
      code: "SHA256_MISMATCH",
      patchPath: resolvedPatch,
      sha256,
      expectedSha256,
      message: `Patch SHA-256 mismatch: expected ${expectedSha256}, got ${sha256}`,
    };
  }

  if (!apply) {
    return {
      ok: true,
      mode: "preview",
      patchPath: resolvedPatch,
      sha256,
    };
  }

  let status = "";
  try {
    status = execFileSync("git", ["status", "--porcelain"], { cwd, encoding: "utf8" }).trim();
  } catch (err) {
    return {
      ok: false,
      code: "GIT_STATUS_FAILED",
      message: err instanceof Error ? err.message : String(err),
    };
  }
  if (status.length > 0) {
    return {
      ok: false,
      code: "DIRTY_TREE",
      message: "Working tree is dirty; refusing to apply patch.",
    };
  }

  let repoRoot = cwd;
  try {
    repoRoot = execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd, encoding: "utf8" }).trim();
  } catch (err) {
    return {
      ok: false,
      code: "GIT_ROOT_FAILED",
      message: err instanceof Error ? err.message : String(err),
    };
  }

  try {
    execFileSync("git", ["apply", "--check", resolvedPatch], { cwd: repoRoot, encoding: "utf8" });
  } catch (err) {
    return {
      ok: false,
      code: "PATCH_CHECK_FAILED",
      message: err instanceof Error ? err.message : String(err),
    };
  }

  try {
    execFileSync("git", ["apply", resolvedPatch], { cwd: repoRoot, encoding: "utf8" });
  } catch (err) {
    return {
      ok: false,
      code: "PATCH_APPLY_FAILED",
      message: err instanceof Error ? err.message : String(err),
    };
  }

  return {
    ok: true,
    mode: "applied",
    patchPath: resolvedPatch,
    sha256,
  };
}

/**
 * Parse CLI flags for switch-on-jam381.mjs.
 * @param {string[]} argv
 */
function parseArgs(argv) {
  /** @type {{ slice?: string, patchPath?: string, expectedSha256?: string, apply: boolean, cwd: string }} */
  const out = { apply: false, cwd: process.cwd() };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--apply") {
      out.apply = true;
    } else if (arg === "--slice" && argv[i + 1]) {
      out.slice = argv[++i];
    } else if (arg === "--patch" && argv[i + 1]) {
      out.patchPath = argv[++i];
    } else if (arg === "--expected-sha256" && argv[i + 1]) {
      out.expectedSha256 = argv[++i];
    } else if (arg === "--cwd" && argv[i + 1]) {
      out.cwd = argv[++i];
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return out;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = parseArgs(process.argv.slice(2));
  let patchPath = args.patchPath;
  if (!patchPath && args.slice) {
    if (!Object.prototype.hasOwnProperty.call(SLICE_PATCHES, args.slice)) {
      console.error(`Unsupported slice: ${args.slice}`);
      process.exit(1);
    }
    patchPath = SLICE_PATCHES[args.slice];
  }
  const result = await runSwitchOn({
    cwd: args.cwd,
    patchPath,
    expectedSha256: args.expectedSha256,
    apply: args.apply,
  });
  console.log(JSON.stringify(result, null, 2));
  process.exit(result.ok ? 0 : 1);
}
