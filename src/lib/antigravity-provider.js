// @ts-check

export const ANTIGRAVITY_TMPFS_MOUNT =
  "/run/sdlc/antigravity:rw,noexec,nosuid,nodev,size=64m,uid=1001,gid=1001,mode=0700";

export const ANTIGRAVITY_CLI_DIR = "/run/sdlc/antigravity/antigravity-cli";
export const ANTIGRAVITY_TOKEN_PATH =
  "/run/sdlc/antigravity/antigravity-cli/antigravity-oauth-token";

export const ANTIGRAVITY_BOOTSTRAP_WRITE = [
  "set -eu",
  "mountpoint=/run/sdlc/antigravity",
  'fstype=$(awk -v p="$mountpoint" \'{ idx = index($0, " - "); if (idx == 0) next; split(substr($0, 1, idx - 1), pre, " "); split(substr($0, idx + 3), post, " "); mp = pre[5]; fs = post[1]; if (mp == p || (mp == "/" && substr(p, 1, 1) == "/") || (length(mp) < length(p) && substr(p, 1, length(mp) + 1) == mp "/")) { if (length(mp) >= best_len) { best_len = length(mp); best_fs = fs } } } END { print best_fs }\' /proc/self/mountinfo 2>/dev/null || true)',
  'if [ "$fstype" != "tmpfs" ]; then',
  '  printf \'%s\\n\' "antigravity credential dir must be a tmpfs mount" >&2',
  "  exit 1",
  "fi",
  "umask 077",
  'install -d -o 1001 -g 1001 -m 0700 "$mountpoint" "$mountpoint/antigravity-cli" "$mountpoint/cache" "$mountpoint/state" "$mountpoint/data"',
  'tmp="${mountpoint}/antigravity-cli/.antigravity-oauth-token.tmp.$$"',
  'trap \'rm -f "$tmp"\' EXIT HUP INT TERM',
  'cat >"$tmp"',
  'if [ ! -s "$tmp" ]; then',
  '  printf \'%s\\n\' "empty antigravity credential refused" >&2',
  "  exit 1",
  "fi",
  'chown 1001:1001 "$tmp"',
  'chmod 0400 "$tmp"',
  'mv -f "$tmp" "${mountpoint}/antigravity-cli/antigravity-oauth-token"',
  'ln -f "${mountpoint}/antigravity-cli/antigravity-oauth-token" "${mountpoint}/credential"',
  "install -d -o 1001 -g 1001 -m 0700 /home/agent/.gemini",
  "if [ -e /home/agent/.gemini/antigravity-cli ] && [ ! -L /home/agent/.gemini/antigravity-cli ]; then",
  '  if [ -d /home/agent/.gemini/antigravity-cli ] && [ -z "$(ls -A /home/agent/.gemini/antigravity-cli)" ]; then',
  "    rmdir /home/agent/.gemini/antigravity-cli",
  "  else",
  '    printf \'%s\\n\' "/home/agent/.gemini/antigravity-cli must be a symlink to tmpfs" >&2',
  "    exit 1",
  "  fi",
  "fi",
  'ln -sfn "${mountpoint}/antigravity-cli" /home/agent/.gemini/antigravity-cli',
  "chown -h 1001:1001 /home/agent/.gemini/antigravity-cli",
  "trap - EXIT HUP INT TERM",
].join("\n");

/**
 * Render the POSIX sh wrapper installed at /usr/local/bin/agy.
 * Fails closed if /run/sdlc/antigravity/credential or antigravity-oauth-token
 * is missing or empty, enforces $HOME/.gemini/antigravity-cli symlink onto tmpfs,
 * redirects XDG_* dirs onto the tmpfs mount, and never exports secret env vars.
 * @param {string} [realBin]
 * @returns {string}
 */
export function renderAntigravityWrapper(realBin = "/usr/local/libexec/agy") {
  const escapedBin = realBin.replace(/'/g, "'\\''");
  return [
    "#!/bin/sh",
    "set -eu",
    "CRED=/run/sdlc/antigravity/credential",
    "CLI_DIR=/run/sdlc/antigravity/antigravity-cli",
    "TOKEN=/run/sdlc/antigravity/antigravity-cli/antigravity-oauth-token",
    'if [ ! -s "$CRED" ] || [ ! -s "$TOKEN" ]; then',
    '  printf \'%s\\n\' "antigravity credential missing or empty" >&2',
    "  exit 1",
    "fi",
    'if [ -n "${HOME:-}" ]; then',
    '  LINK="$HOME/.gemini/antigravity-cli"',
    '  mkdir -p "$HOME/.gemini"',
    '  if [ -L "$LINK" ]; then',
    '    target=$(readlink "$LINK" || true)',
    '    if [ "$target" != "$CLI_DIR" ]; then',
    '      printf \'%s\\n\' "antigravity-cli symlink does not target tmpfs" >&2',
    "      exit 1",
    "    fi",
    '  elif [ -e "$LINK" ]; then',
    '    printf \'%s\\n\' "antigravity-cli path must be a symlink to tmpfs" >&2',
    "    exit 1",
    "  else",
    '    ln -s "$CLI_DIR" "$LINK"',
    "  fi",
    "fi",
    "export XDG_CONFIG_HOME=/run/sdlc/antigravity",
    "export XDG_CACHE_HOME=/run/sdlc/antigravity/cache",
    "export XDG_STATE_HOME=/run/sdlc/antigravity/state",
    "export XDG_DATA_HOME=/run/sdlc/antigravity/data",
    "unset GEMINI_API_KEY GOOGLE_API_KEY ANTIGRAVITY_TOKEN",
    `exec '${escapedBin}' "$@"`,
    "",
  ].join("\n");
}

/**
 * Verify both default Antigravity models start cleanly.
 * @param {{
 *   models?: string[],
 *   runModel: (model: string) => Promise<{ ok: boolean, output?: string }>,
 * }} opts
 */
export async function bootstrapStartCheck({ models = ["gemini-neon", "gemini-helium"], runModel }) {
  for (const model of models) {
    const res = await runModel(model);
    if (!res || !res.ok) {
      return { ok: false, failedModel: model, output: res?.output ?? "" };
    }
  }
  return { ok: true, models: [...models] };
}
