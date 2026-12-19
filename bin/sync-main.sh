#!/bin/sh
# Keep this clean checkout current with origin/main. Run by an Orca automation
# --precheck, so it ALWAYS exits 1: a non-zero precheck skips the model run.
# Fast-forward only. Never resets, stashes or edits. Failures are written to
# .sync-error (cleared on the next success); the last good sync to .sync-status.
set -u
PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:/usr/bin:/bin"
ROOT=$(cd "$(dirname "$0")/.." && pwd -P)
cd "$ROOT" || exit 1
ERR="$ROOT/.sync-error"
LOCK="$ROOT/.git/sync-main.lock"

fail() {
  printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$1" > "$ERR"
  rmdir "$LOCK" 2>/dev/null
  exit 1
}

[ -n "$(find "$LOCK" -maxdepth 0 -mmin +10 2>/dev/null)" ] && rmdir "$LOCK" 2>/dev/null # stale lock from a crash
mkdir "$LOCK" 2>/dev/null || exit 1 # another sync is running
[ "$(git rev-parse --abbrev-ref HEAD 2>/dev/null)" = main ] || fail 'not on branch main'
[ -z "$(git status --porcelain --untracked-files=no)" ] || fail 'working tree is dirty; refusing to touch it'
git fetch --quiet origin main 2>/dev/null || fail 'git fetch origin main failed'
git merge-base --is-ancestor HEAD origin/main 2>/dev/null || fail 'local main diverged from origin/main'

OLD=$(git rev-parse HEAD)
if [ "$OLD" != "$(git rev-parse origin/main)" ]; then
  git merge --quiet --ff-only origin/main >/dev/null 2>&1 || fail 'ff-only merge failed'
  printf '%s\n' "$OLD" > "$ROOT/.sync-prev"
  if ! git diff --quiet "$OLD" HEAD -- package-lock.json; then
    npm ci --omit=dev --ignore-scripts >/dev/null 2>&1 || fail 'npm ci failed'
  fi
  if ! git diff --quiet "$OLD" HEAD -- pnpm-lock.yaml; then
    pnpm install --frozen-lockfile --prod --ignore-scripts >/dev/null 2>&1 || fail 'pnpm install failed'
  fi
fi
"$ROOT/bin/sdlc" skills link --repair >/dev/null 2>"$ROOT/.sync-link-err" || fail "sdlc skills link --repair failed: $(head -c 400 "$ROOT/.sync-link-err")"
rm -f "$ERR" "$ROOT/.sync-link-err"
printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$(git rev-parse HEAD)" > "$ROOT/.sync-status"
rmdir "$LOCK" 2>/dev/null
exit 1
