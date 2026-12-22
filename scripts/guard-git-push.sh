#!/usr/bin/env bash
# guard-git-push.sh [--check] <repo-path>...   (JAM-354, REQ-GUARD-1..4)
#
# Applies a host push guard to each repo:
#   - resets credential.helper to empty in LOCAL config (neutralizes host helpers)
#   - installs a guard pre-push hook that refuses pushes unless SDLC_IN_CONTAINER=1
#     or /.dockerenv exists (SDLC_IN_CONTAINER=0 forces host even inside a container)
#   - repos with core.hooksPath set (husky style) are chained: core.hooksPath points
#     at a guard-owned dir whose pre-push refuses on host and otherwise execs the
#     original hooks; other original hooks get pass-through shims
#   - skips repos that already have a foreign pre-push hook at the default location
# --check: exit 0 if every repo is guarded, 1 if any is open, 2 usage error.
set -u

MARKER="# sdlc:guard-git-push v1"
GUARD_HOOKS_REL=".git/sdlc-guard-hooks"

usage() {
  echo "usage: guard-git-push.sh [--check] <repo-path>..." >&2
  exit 2
}

[ $# -ge 1 ] || usage
MODE=apply
if [ "${1:-}" = "--check" ]; then
  MODE=check
  shift
fi
[ $# -ge 1 ] || usage
for arg in "$@"; do
  case "$arg" in
    -*) usage ;;
  esac
done

refuse() {
  echo "REFUSED: git push from host blocked by guard-git-push; push from the container or set SDLC_IN_CONTAINER=1" >&2
  exit 1
}

resolve() {
  git -C "$1" rev-parse --show-toplevel 2>/dev/null
}

# --- apply ---------------------------------------------------------------

hook_script() {
  # $1 = original hooks dir relative to worktree top ("" if none)
  cat <<EOF
#!/bin/sh
$MARKER
# sdlc:orig-hooks-path $1
if [ "\${SDLC_IN_CONTAINER:-}" = "1" ]; then
  :
elif [ "\${SDLC_IN_CONTAINER:-}" = "0" ] || [ ! -e /.dockerenv ]; then
  echo "REFUSED: git push from host blocked by guard-git-push; push from the container or set SDLC_IN_CONTAINER=1" >&2
  exit 1
fi
orig="\$(sed -n 's/^# sdlc:orig-hooks-path //p' "\$0")"
if [ -n "\$orig" ] && [ -x "\$orig/pre-push" ]; then
  exec "\$orig/pre-push" "\$@"
fi
exit 0
EOF
}

apply_repo() {
  local repo="$1"
  local top gitdir
  top="$(resolve "$repo")" || { echo "guard: not a git working repo: $repo" >&2; return 1; }
  gitdir="$(git -C "$top" rev-parse --absolute-git-dir)"
  # Linked worktrees and other gitfile layouts keep state outside the worktree;
  # installing a worktree-local guard there is out of scope.
  if [ ! -d "$top/.git" ]; then
    echo "guard: linked worktree or gitfile layout not supported: $repo" >&2
    return 1
  fi

  # REQ-GUARD-2: neutralize local credential helpers with one empty entry.
  git -C "$top" config --local --unset-all credential.helper >/dev/null 2>&1 || true
  git -C "$top" config --local --replace-all credential.helper ""

  local hooks
  hooks="$(git -C "$top" config --get core.hooksPath 2>/dev/null || true)"

  if [ -z "$hooks" ]; then
    # Default hook location: install directly, never clobber a foreign hook.
    local hook="$gitdir/hooks/pre-push"
    if [ -f "$hook" ] && ! head -n 3 "$hook" 2>/dev/null | grep -qF "$MARKER"; then
      echo "skip: $top has an existing foreign pre-push hook" >&2
      return 0
    fi
    mkdir -p "$(dirname "$hook")"
    hook_script "" > "$hook" || return 1
    chmod 755 "$hook"
    echo "guarded: $top (default hooks)" >&2
    return 0
  fi

  # core.hooksPath set (husky style): chain through a guard-owned hooks dir.
  local guarddir_rel="$GUARD_HOOKS_REL"
  local guarddir="$gitdir/sdlc-guard-hooks"
  local orig="$hooks"
  if [ "$hooks" = "$guarddir_rel" ] && [ -f "$guarddir/pre-push" ]; then
    # Already chained: keep the recorded original path (idempotent re-apply).
    orig="$(sed -n 's/^# sdlc:orig-hooks-path //p' "$guarddir/pre-push" | head -n 1)"
    [ -n "$orig" ] || orig=""
  fi
  local origabs
  case "$orig" in
    /*) origabs="$orig" ;;
    *) origabs="$top/$orig" ;;
  esac
  mkdir -p "$guarddir"
  hook_script "$orig" > "$guarddir/pre-push" || return 1
  chmod 755 "$guarddir/pre-push"
  # Pass-through shims so the repo's own other hooks (pre-commit, commit-msg...)
  # keep running from the guard-owned dir.
  if [ -d "$origabs" ]; then
    local f name
    for f in "$origabs"/*; do
      [ -f "$f" ] || continue
      name="$(basename "$f")"
      [ "$name" = "pre-push" ] && continue
      case "$name" in
        *.sample) continue ;;
      esac
      printf '#!/bin/sh\nexec "%s/%s" "$@"\n' "$orig" "$name" > "$guarddir/$name"
      chmod 755 "$guarddir/$name"
    done
  fi
  git -C "$top" config --local core.hooksPath "$guarddir_rel"
  echo "guarded: $top (chained over $orig)" >&2
}

# --- check ----------------------------------------------------------------

check_repo() {
  local repo="$1" top gitdir hooks ok=1
  top="$(resolve "$repo")" || { echo "open: $repo (not a git working repo)" >&2; return 1; }
  gitdir="$(git -C "$top" rev-parse --absolute-git-dir)"

  if ! git -C "$top" config --local --get-all credential.helper >/dev/null 2>&1 \
     || [ -n "$(git -C "$top" config --local --get-all credential.helper | tr -d '[:space:]')" ]; then
    echo "open: $top (credential.helper not reset to empty)" >&2
    ok=0
  fi

  hooks="$(git -C "$top" config --get core.hooksPath 2>/dev/null || true)"
  if [ -z "$hooks" ]; then
    if [ -f "$gitdir/hooks/pre-push" ] && head -n 3 "$gitdir/hooks/pre-push" 2>/dev/null | grep -qF "$MARKER"; then
      :
    else
      echo "open: $top (no guard pre-push hook)" >&2
      ok=0
    fi
  elif [ "$hooks" = "$GUARD_HOOKS_REL" ] \
     && [ -f "$gitdir/sdlc-guard-hooks/pre-push" ] \
     && head -n 3 "$gitdir/sdlc-guard-hooks/pre-push" 2>/dev/null | grep -qF "$MARKER"; then
    :
  else
    echo "open: $top (core.hooksPath not guard-owned)" >&2
    ok=0
  fi
  [ "$ok" = 1 ]
}

rc=0
for repo in "$@"; do
  if [ "$MODE" = apply ]; then
    apply_repo "$repo" || rc=1
  else
    check_repo "$repo" || rc=1
  fi
done
exit "$rc"
