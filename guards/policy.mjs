import { realpathSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, dirname, resolve, relative, sep } from "node:path";

const within = (path, root) => {
  const rel = relative(root, path);
  return (
    rel === "" ||
    (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
  );
};

/** Pure policy over a filesystem snapshot. No command is parsed or executed.
 * Blanket denial means cd, git -C, aliases, env, eval and malformed shell syntax
 * cannot turn a denied tool into an allowed one.
 */
export function decide({
  cwd,
  tool,
  command,
  container = false,
  workspaceRoots,
  vaultRoots,
  vaultWorktree = false,
}) {
  if (container)
    return {
      allow: true,
      reason: "SDLC_CONTAINER=1; container policy applies",
    };
  if (
    vaultWorktree ||
    vaultRoots.some((root) => within(cwd[cwd.length - 1], root))
  ) {
    return { allow: true, reason: "Second Brain vault exemption" };
  }
  if (cwd.some((path) => workspaceRoots.some((root) => within(path, root)))) {
    return {
      allow: false,
      reason:
        "Host agent tools are disabled in Orca child workspaces; use sdlc worker start in a recipe container",
    };
  }
  return { allow: true, reason: "Outside Orca child workspaces" };
}

// Preserve symlink/.. semantics by passing the original absolute path to the OS.
// For nonexistent paths, resolve the nearest existing parent (fail closed in scope).
function canonical(path) {
  try {
    return realpathSync.native(path);
  } catch {
    const parent = dirname(path);
    if (parent === path) return resolve(path);
    return join(
      canonical(parent),
      path.slice(parent.length + (parent === "/" ? 0 : 1)),
    );
  }
}

function isVaultWorktree(cwd, vault) {
  try {
    const common = realpathSync.native(join(vault, ".git"));
    let dir = realpathSync.native(cwd);
    while (true) {
      const dotgit = join(dir, ".git");
      try {
        if (statSync(dotgit).isDirectory())
          return realpathSync.native(dotgit) === common;
        const line = readFileSync(dotgit, "utf8").trim();
        if (!line.startsWith("gitdir: ")) return false;
        const gitdir = resolve(dir, line.slice(8));
        const commonDir = readFileSync(
          join(gitdir, "commondir"),
          "utf8",
        ).trim();
        const backpointer = readFileSync(join(gitdir, "gitdir"), "utf8").trim();
        return (
          within(realpathSync.native(gitdir), join(common, "worktrees")) &&
          realpathSync.native(resolve(gitdir, commonDir)) === common &&
          realpathSync.native(backpointer) === realpathSync.native(dotgit)
        );
      } catch (error) {
        if (error.code !== "ENOENT") return false;
      }
      const parent = dirname(dir);
      if (dir === parent) return false;
      dir = parent;
    }
  } catch {
    return false;
  }
}

/** Resolve host context once, then use the pure decision function.
 * home/env are adapter-owned values, NEVER values from tool input.
 */
export function checkHostGuard(
  { cwd, tool = "", command = "" },
  { home = homedir(), env = process.env } = {},
) {
  const absolute =
    typeof cwd === "string" && isAbsolute(cwd) ? cwd : process.cwd();
  const workspace = join(home, "orca", "workspaces");
  const vault = join(home, "Documents", "Second Brain");
  return decide({
    cwd: [resolve(absolute), canonical(absolute)],
    tool,
    command,
    container: env.SDLC_CONTAINER === "1",
    workspaceRoots: [resolve(workspace), canonical(workspace)],
    vaultRoots: [canonical(vault)],
    vaultWorktree: isVaultWorktree(absolute, vault),
  });
}
