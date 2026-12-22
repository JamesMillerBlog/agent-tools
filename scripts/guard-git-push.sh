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

# Never let inherited repository-selection variables redirect git into another
# repository (review JAM-354: GIT_DIR=/other/.git would guard the wrong repo).
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_CONFIG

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

# Escape a value so it interpolates safely inside double quotes in generated shims.
shell_escape() {
  printf '%s' "$1" | sed -e 's/[\\"$`]/\\&/g'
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
  git -C "$top" config --local --replace-all credential.helper "" \
    || { echo "guard: credential.helper reset failed in $top" >&2; return 1; }

  # --path expands values like ~/hooks so the chain records a usable path.
  local hooks
  hooks="$(git -C "$top" config --path --get core.hooksPath 2>/dev/null || true)"

  if [ -z "$hooks" ]; then
    # Default hook location: install directly, never clobber a foreign hook.
    local hook="$gitdir/hooks/pre-push"
    if [ -f "$hook" ] && ! head -n 3 "$hook" 2>/dev/null | grep -qF "$MARKER"; then
      echo "skip: $top has an existing foreign pre-push hook" >&2
      return 0
    fi
    mkdir -p "$(dirname "$hook")"
    hook_script "" > "$hook" || return 1
    chmod 755 "$hook" || return 1
    echo "guarded: $top (default hooks)" >&2
    return 0
  fi

  # core.hooksPath set (husky style): chain through a guard-owned hooks dir.
  local guarddir_rel="$GUARD_HOOKS_REL"
  local guarddir="$gitdir/sdlc-guard-hooks"
  local orig="$hooks"
  if [ "$hooks" = "$guarddir_rel" ]; then
    # Already chained: reuse the original path recorded in the guard hook
    # (idempotent re-apply). Never chain the guard onto itself.
    if [ -f "$guarddir/pre-push" ]; then
      orig="$(sed -n 's/^# sdlc:orig-hooks-path //p' "$guarddir/pre-push" | head -n 1)"
    fi
    if [ -z "$orig" ] || [ "$orig" = "$guarddir_rel" ]; then
      echo "guard: guard-owned core.hooksPath in $top has no recoverable original; reset core.hooksPath manually and re-apply" >&2
      return 1
    fi
  fi
  local origabs
  case "$orig" in
    /*) origabs="$orig" ;;
    *) origabs="$top/$orig" ;;
  esac
  mkdir -p "$guarddir"
  hook_script "$orig" > "$guarddir/pre-push" || return 1
  chmod 755 "$guarddir/pre-push" || return 1
  # Pass-through shims so the repo's own other hooks (pre-commit, commit-msg...)
  # keep running from the guard-owned dir. Each shim is a no-op when the
  # original hook is gone or not executable, matching git's own behavior.
  if [ -d "$origabs" ]; then
    local f name target
    for f in "$origabs"/*; do
      [ -f "$f" ] || continue
      name="$(basename "$f")"
      [ "$name" = "pre-push" ] && continue
      case "$name" in
        *.sample) continue ;;
      esac
      target="$(shell_escape "$orig")/$(shell_escape "$name")"
      printf '#!/bin/sh\ntarget="%s"\n[ -x "$target" ] || exit 0\nexec "$target" "$@"\n' "$target" > "$guarddir/$name" || return 1
      chmod 755 "$guarddir/$name" || return 1
    done
  fi
  git -C "$top" config --local core.hooksPath "$guarddir_rel" \
    || { echo "guard: core.hooksPath update failed in $top" >&2; return 1; }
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
    if [ -f "$gitdir/hooks/pre-push" ] && [ -x "$gitdir/hooks/pre-push" ] \
       && head -n 3 "$gitdir/hooks/pre-push" 2>/dev/null | grep -qF "$MARKER"; then
      :
    else
      echo "open: $top (no executable guard pre-push hook)" >&2
      ok=0
    fi
  elif [ "$hooks" = "$GUARD_HOOKS_REL" ] \
     && [ -f "$gitdir/sdlc-guard-hooks/pre-push" ] \
     && [ -x "$gitdir/sdlc-guard-hooks/pre-push" ] \
     && head -n 3 "$gitdir/sdlc-guard-hooks/pre-push" 2>/dev/null | grep -qF "$MARKER"; then
    # Guard hook active: reject a corrupted self-chain and report original
    # hooks that were added after apply and still lack a pass-through shim.
    local orig f name oabs
    orig="$(sed -n 's/^# sdlc:orig-hooks-path //p' "$gitdir/sdlc-guard-hooks/pre-push" | head -n 1)"
    if [ "$orig" = "$GUARD_HOOKS_REL" ]; then
      echo "open: $top (guard pre-push chains to itself; reset core.hooksPath and re-apply)" >&2
      ok=0
    fi
    oabs=""
    case "$orig" in
      /*) oabs="$orig" ;;
      "$GUARD_HOOKS_REL"|"") ;;
      *) oabs="$top/$orig" ;;
    esac
    if [ -n "$oabs" ] && [ -d "$oabs" ]; then
      for f in "$oabs"/*; do
        [ -f "$f" ] || continue
        name="$(basename "$f")"
        [ "$name" = "pre-push" ] && continue
        case "$name" in
          *.sample) continue ;;
        esac
        if [ ! -f "$gitdir/sdlc-guard-hooks/$name" ]; then
          echo "open: $top (missing shim for $name; re-run apply)" >&2
          ok=0
        fi
      done
    fi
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
