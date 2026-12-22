#!/usr/bin/env bash
# guard-git-push.sh [--check] <repo-path>...   (JAM-354, REQ-GUARD-1..4)
#
# Applies a host push guard to each repo:
#   - resets every credential.*.helper (unscoped and URL-scoped) in LOCAL and
#     WORKTREE config (global/system config is out of scope for this guard)
#   - installs a guard pre-push hook that refuses pushes unless they come from
#     the container (SDLC_IN_CONTAINER=1 or /.dockerenv; =0 forces host).
#     NOTE: on a host that is itself a container, /.dockerenv exists there and
#     the fallback makes the guard inert for pushes without an explicit
#     SDLC_IN_CONTAINER value; audit such hosts with SDLC_IN_CONTAINER=0
#   - repos with core.hooksPath set (husky style) are chained: core.hooksPath
#     points at a guard-owned dir whose pre-push refuses on host and otherwise
#     execs the original hooks; other original hooks get pass-through shims
#   - refuses paths containing control characters, refuses to write through
#     symlinks, and keeps every write inside the repo's git dir
#   - skips repos that already have a foreign pre-push hook at the default
#     location WITHOUT touching their config (full skip; --check reports them)
# --check: exit 0 if every repo is guarded, 1 if any is open, 2 usage error.
#   A guarded repo must also have an untampered guard hook (byte-exact match
#   against the generated body) and executable, unmodified shims.
set -u

# Never let inherited environment variables redirect git into another
# repository or override its config sources (review JAM-354: GIT_DIR would
# guard the wrong repo; GIT_CONFIG_* / GIT_COMMON_DIR would read and write a
# foreign config).
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_CONFIG GIT_COMMON_DIR
unset GIT_CONFIG_GLOBAL GIT_CONFIG_SYSTEM GIT_CONFIG_NOSYSTEM
unset GIT_CONFIG_COUNT GIT_CONFIG_PARAMETERS GIT_TEMPLATE_DIR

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

resolve() {
  git -C "$1" rev-parse --show-toplevel 2>/dev/null
}

worktree_config_enabled() {
  [ "$(git -C "$1" config --local --get extensions.worktreeConfig 2>/dev/null || true)" = "true" ]
}

# Keys whose effective local/worktree values come from files other than the
# repo's own config files, i.e. pulled in via include.path / includeIf. Those
# values are invisible to file-scoped reads (git config --local does not
# follow includes), so both the reset and --check must treat them as foreign.
config_outsiders() {
  git -C "$1" config --list --show-origin --show-scope 2>/dev/null \
    | awk '
        ($1 == "local" || $1 == "worktree") && $2 ~ /^file:/ {
          origin = $2; sub(/^file:/, "", origin)
          if (origin != ".git/config" && origin != ".git/config.worktree") {
            key = $3; sub(/=.*$/, "", key)
            print key
          }
        }'
}

guard_relevant_outsider() {
  config_outsiders "$1" "$2" \
    | grep -E '^(credential(\..*)?\.helper|core\.hooksPath)$' | head -n 1
}

# $1 = secured target path; content on stdin. Write through a temp file and
# rename: rename replaces a destination symlink instead of following it, so a
# racing swap of the target cannot redirect the write.
install_file() {
  local t="$1" tmp
  tmp="$t.tmp.$$"
  cat > "$tmp" || return 1
  mv -f -- "$tmp" "$t" || return 1
}

# Paths reach generated shell text and config writes; a path containing
# control characters (newline, tab, ...) cannot be embedded safely, so it is
# rejected outright instead of quoted.
assert_no_control() {
  case "$1" in
    *[[:cntrl:]]*)
      echo "guard: refusing path containing control characters: $2" >&2
      return 1
      ;;
  esac
  return 0
}

# Every write target must live under the repo's real git dir and must be
# reachable without following any symlink, so writes cannot land outside the
# repo through a swapped .git/hooks or guard dir.
secure_write_path() {
  local t="$1" base="$2" rel comp rest
  local cur="$base"
  case "$t" in
    "$base"/*) ;;
    *)
      echo "guard: write target outside git dir: $t" >&2
      return 1
      ;;
  esac
  rel="${t#"$base"/}"
  while [ -n "$rel" ]; do
    comp="${rel%%/*}"
    if [ "$comp" = "$rel" ]; then rest=""; else rest="${rel#*/}"; fi
    cur="$cur/$comp"
    if [ -L "$cur" ]; then
      echo "guard: refusing symlink in write path: $cur" >&2
      return 1
    fi
    if [ "$rest" != "" ] && [ -e "$cur" ] && [ ! -d "$cur" ]; then
      echo "guard: not a directory in write path: $cur" >&2
      return 1
    fi
    rel="$rest"
  done
  return 0
}

# Reset every credential.*.helper (unscoped and URL-scoped) in local and
# worktree config. The unscoped key becomes a single empty entry; URL-scoped
# keys are removed. A single --replace-all avoids losing the previous value if
# the write fails. Global and system config stay untouched (out of scope).
reset_credential_helpers() {
  local top="$1" scope key
  # Unscoped local helper: one atomic --replace-all makes it a single empty
  # entry (REQ-GUARD-2) and keeps the previous value if the write fails.
  git -C "$top" config --local --replace-all credential.helper "" \
    || { echo "guard: credential.helper reset failed in $top" >&2; return 1; }
  # A worktree-scoped unscoped helper stacks above the local one and survives
  # a local-only reset, so reset it in the same scope when the extension is on.
  if worktree_config_enabled "$top"; then
    git -C "$top" config --worktree --replace-all credential.helper "" \
      || { echo "guard: worktree credential.helper reset failed in $top" >&2; return 1; }
  fi
  # URL-scoped helpers (credential.<url>.helper) would still apply on matching
  # remotes, so every remaining one is removed from local and worktree config.
  for scope in local worktree; do
    while IFS= read -r key; do
      [ -n "$key" ] || continue
      [ "$key" = "credential.helper" ] && continue
      git -C "$top" config --$scope --unset-all "$key" >/dev/null 2>&1 \
        || { echo "guard: $key reset failed in $top" >&2; return 1; }
    done < <(git -C "$top" config --$scope --name-only --get-regexp '^credential(\..*)?\.helper$' 2>/dev/null || true)
  done
  return 0
}

# --- apply ---------------------------------------------------------------

hook_script() {
  # $1 = original hooks dir relative to worktree top ("" if none). Callers
  # reject control characters in $1 first, so the comment stays one line and
  # nothing after it can execute.
  cat <<EOF
#!/bin/sh
$MARKER
# sdlc:orig-hooks-path $1
if [ "\${SDLC_IN_CONTAINER:-}" = "1" ]; then
  :
elif [ "\${SDLC_IN_CONTAINER:-}" = "0" ] || [ ! -e /.dockerenv ]; then
  echo "REFUSED: git push from host blocked by guard-git-push; push from the container instead" >&2
  exit 1
fi
orig="\$(sed -n 's/^# sdlc:orig-hooks-path //p' "\$0")"
if [ -n "\$orig" ]; then
  # Never exec a guard-owned hooks dir: a self-chain would loop forever.
  case "\$orig" in
    */sdlc-guard-hooks|sdlc-guard-hooks)
      echo "guard: refusing self-chain onto \$orig" >&2
      exit 1
      ;;
  esac
  if [ -x "\$orig/pre-push" ]; then
    exec "\$orig/pre-push" "\$@"
  fi
fi
exit 0
EOF
}

# Escape a value so it interpolates safely inside double quotes in generated shims.
shell_escape() {
  printf '%s' "$1" | sed -e 's/[\\"$`]/\\&/g'
}

shim_script() {
  # $1 = shell-escaped target path
  printf '#!/bin/sh\ntarget="%s"\n[ -x "$target" ] || exit 0\nexec "$target" "$@"\n' "$1"
}

apply_repo() {
  local repo="$1"
  local top gitdir gitdir_real
  top="$(resolve "$repo")" || { echo "guard: not a git working repo: $repo" >&2; return 1; }
  assert_no_control "$top" "repo path" || return 1
  gitdir="$(git -C "$top" rev-parse --absolute-git-dir)"
  # Linked worktrees and other gitfile layouts keep state outside the worktree;
  # installing a worktree-local guard there is out of scope. A symlinked .git
  # would redirect every write, so it is refused outright.
  if [ ! -d "$top/.git" ]; then
    echo "guard: linked worktree or gitfile layout not supported: $repo" >&2
    return 1
  fi
  if [ -L "$top/.git" ]; then
    echo "guard: refusing symlinked .git in $repo" >&2
    return 1
  fi
  gitdir_real="$(realpath -e "$gitdir" 2>/dev/null)" \
    || { echo "guard: cannot resolve git dir of $repo" >&2; return 1; }

  # git config writes follow a symlinked config file outside the repo, so
  # refuse before any write touches it.
  if [ -L "$gitdir_real/config" ]; then
    echo "guard: refusing symlinked .git/config in $repo" >&2
    return 1
  fi
  if worktree_config_enabled "$top" && [ -L "$gitdir_real/config.worktree" ]; then
    echo "guard: refusing symlinked .git/config.worktree in $repo" >&2
    return 1
  fi
  # Values pulled in through include.path / includeIf are invisible to the
  # file-scoped reset below, so refuse instead of printing guarded over a
  # config the guard never controlled.
  local outsider
  outsider="$(guard_relevant_outsider "$top" "$gitdir_real")"
  if [ -n "$outsider" ]; then
    echo "guard: refusing $top: $outsider is set by an included config file; merge it into .git/config or remove the include" >&2
    return 1
  fi

  # A worktree-level core.hooksPath outranks any local write at runtime, so the
  # guard path must land in the same scope; never print guarded while shadowed.
  local hooks_scope="local"
  if worktree_config_enabled "$top" \
     && [ -n "$(git -C "$top" config --worktree --get core.hooksPath 2>/dev/null || true)" ]; then
    hooks_scope="worktree"
  fi

  # --path expands values like ~/hooks so the chain records a usable path.
  local hooks
  hooks="$(git -C "$top" config --path --get core.hooksPath 2>/dev/null || true)"
  assert_no_control "$hooks" "core.hooksPath" || return 1

  # Canonical form (must not follow the comparison through aliases like
  # ./.git/sdlc-guard-hooks or an absolute path: a self-chain loops forever).
  local guarddir_real="$gitdir_real/sdlc-guard-hooks" hooks_real=""
  case "$hooks" in
    "") ;;
    /*) hooks_real="$(realpath -m "$hooks")" ;;
    *) hooks_real="$(realpath -m "$top/$hooks")" ;;
  esac

  if [ -z "$hooks_real" ]; then
    # Default hook location: install directly, never clobber a foreign hook.
    local hook="$gitdir_real/hooks/pre-push"
    if [ -L "$hook" ]; then
      echo "guard: refusing symlinked pre-push hook: $hook" >&2
      return 1
    fi
    if [ -f "$hook" ] && ! head -n 3 "$hook" 2>/dev/null | grep -qF "$MARKER"; then
      # Full skip: a foreign hook stays authoritative, so the repo keeps its
      # config untouched too (--check reports it open until it is resolved).
      echo "skip: $top has an existing foreign pre-push hook; repo left untouched" >&2
      return 0
    fi
    reset_credential_helpers "$top" || return 1
    mkdir -p "$gitdir_real/hooks" \
      || { echo "guard: cannot create hooks dir in $top" >&2; return 1; }
    secure_write_path "$hook" "$gitdir_real" || return 1
    hook_script "" | install_file "$hook" || return 1
    chmod 755 "$hook" || return 1
    echo "guarded: $top (default hooks)" >&2
    return 0
  fi

  # core.hooksPath set (husky style): chain through a guard-owned hooks dir.
  local orig
  if [ "$hooks_real" = "$guarddir_real" ]; then
    # Already chained under any alias form: recover the original path from the
    # guard hook instead of chaining the guard onto itself.
    orig=""
    if [ -f "$guarddir_real/pre-push" ]; then
      orig="$(sed -n 's/^# sdlc:orig-hooks-path //p' "$guarddir_real/pre-push" | head -n 1)"
    fi
    if [ -z "$orig" ]; then
      echo "guard: guard-owned core.hooksPath in $top has no recoverable original; reset core.hooksPath manually and re-apply" >&2
      return 1
    fi
    assert_no_control "$orig" "recorded original hooks path" || return 1
    local orig_recover_real
    case "$orig" in
      /*) orig_recover_real="$(realpath -m "$orig")" ;;
      *) orig_recover_real="$(realpath -m "$top/$orig")" ;;
    esac
    if [ "$orig_recover_real" = "$guarddir_real" ]; then
      echo "guard: guard-owned core.hooksPath in $top has no recoverable original; reset core.hooksPath manually and re-apply" >&2
      return 1
    fi
  else
    orig="$hooks"
  fi
  assert_no_control "$orig" "original hooks path" || return 1

  reset_credential_helpers "$top" || return 1

  local origabs
  case "$orig" in
    /*) origabs="$orig" ;;
    *) origabs="$top/$orig" ;;
  esac

  mkdir -p "$guarddir_real" \
    || { echo "guard: cannot create guard hooks dir in $top" >&2; return 1; }
  secure_write_path "$guarddir_real/pre-push" "$gitdir_real" || return 1
  hook_script "$orig" | install_file "$guarddir_real/pre-push" || return 1
  chmod 755 "$guarddir_real/pre-push" || return 1

  # Pass-through shims so the repo's own other hooks (pre-commit, commit-msg...)
  # keep running from the guard-owned dir. Each shim is a no-op when the
  # original hook is gone or not executable, matching git's own behavior.
  local f name target keep k
  local -a kept=("pre-push")
  if [ -d "$origabs" ]; then
    local target
    for f in "$origabs"/*; do
      [ -f "$f" ] || continue
      name="$(basename "$f")"
      case "$name" in
        pre-push | *.sample) continue ;;
      esac
      assert_no_control "$name" "original hook name" || return 1
      kept+=("$name")
      target="$(shell_escape "$orig")/$(shell_escape "$name")"
      secure_write_path "$guarddir_real/$name" "$gitdir_real" || return 1
      shim_script "$target" | install_file "$guarddir_real/$name" || return 1
      chmod 755 "$guarddir_real/$name" || return 1
    done
  fi
  # Prune orphaned shims from earlier applies so the guard dir mirrors the
  # original hooks dir (pre-push itself is always current). Names are matched
  # exactly per entry so a hook name containing a space cannot count as kept.
  for f in "$guarddir_real"/*; do
    [ -f "$f" ] || continue
    name="$(basename "$f")"
    keep=0
    for k in "${kept[@]}"; do
      if [ "$k" = "$name" ]; then keep=1; break; fi
    done
    if [ "$keep" != 1 ]; then
      secure_write_path "$guarddir_real/$name" "$gitdir_real" || return 1
      rm -f -- "$guarddir_real/$name" || return 1
    fi
  done
  git -C "$top" config --$hooks_scope core.hooksPath "$GUARD_HOOKS_REL" \
    || { echo "guard: core.hooksPath update failed in $top ($hooks_scope scope)" >&2; return 1; }
  echo "guarded: $top (chained over $orig)" >&2
}

# --- check ----------------------------------------------------------------

check_repo() {
  local repo="$1" top gitdir gitdir_real ok=1
  top="$(resolve "$repo")" || { echo "open: $repo (not a git working repo)" >&2; return 1; }
  gitdir="$(git -C "$top" rev-parse --absolute-git-dir)"
  gitdir_real="$(realpath -e "$gitdir" 2>/dev/null)" \
    || { echo "open: $top (no git dir)" >&2; return 1; }

  # git config writes follow a symlinked config file outside the repo; such a
  # repo is not safe to guard and not guarded.
  if [ -L "$gitdir_real/config" ]; then
    echo "open: $top (symlinked .git/config)" >&2
    ok=0
  fi
  if worktree_config_enabled "$top" && [ -L "$gitdir_real/config.worktree" ]; then
    echo "open: $top (symlinked .git/config.worktree)" >&2
    ok=0
  fi
  # Values pulled in through include.path / includeIf are invisible to the
  # file-scoped checks below; fail open while any of them is active.
  local outsider
  outsider="$(guard_relevant_outsider "$top" "$gitdir_real")"
  if [ -n "$outsider" ]; then
    echo "open: $top ($outsider is set by an included config file)" >&2
    ok=0
  fi

  # The unscoped local helper must be reset to a single empty entry, and no
  # non-empty credential.*.helper may remain in local or worktree config
  # (URL-scoped helpers would otherwise silently apply on matching remotes).
  local vals scope line key
  vals="$(git -C "$top" config --local --get-all credential.helper 2>/dev/null)" \
    || { echo "open: $top (credential.helper not reset to empty)" >&2; ok=0; }
  if [ -n "$(printf '%s' "$vals" | tr -d '[:space:]')" ]; then
    echo "open: $top (credential.helper not reset to empty)" >&2
    ok=0
  fi
  for scope in local worktree; do
    while IFS= read -r line; do
      [ -n "$line" ] || continue
      key="${line%% *}"
      case "${line#"$key"}" in
        *[![:space:]]*)
          echo "open: $top (non-empty $scope helper: $key)" >&2
          ok=0
          ;;
      esac
    done < <(git -C "$top" config --$scope --get-regexp '^credential(\..*)?\.helper$' 2>/dev/null || true)
  done

  local hooks guarddir_real="$gitdir_real/sdlc-guard-hooks" hooks_real=""
  hooks="$(git -C "$top" config --get core.hooksPath 2>/dev/null || true)"
  case "$hooks" in
    "") ;;
    /*) hooks_real="$(realpath -m "$hooks")" ;;
    *) hooks_real="$(realpath -m "$top/$hooks")" ;;
  esac

  if [ -z "$hooks_real" ]; then
    local hook="$gitdir_real/hooks/pre-push" expected
    if [ -L "$hook" ]; then
      echo "open: $top (pre-push hook is a symlink: $hook)" >&2
      ok=0
    elif [ -f "$hook" ] && [ -x "$hook" ] \
      && head -n 3 "$hook" 2>/dev/null | grep -qF "$MARKER"; then
      # The marker alone proves nothing: the hook must match the generated
      # guard body byte for byte, or a gutted hook would still pass.
      expected="$(hook_script "")"
      if ! printf '%s\n' "$expected" | cmp -s - "$hook"; then
        echo "open: $top (guard pre-push modified; re-run apply)" >&2
        ok=0
      fi
    else
      echo "open: $top (no executable guard pre-push hook)" >&2
      ok=0
    fi
  elif [ "$hooks_real" = "$guarddir_real" ]; then
    local ghook="$guarddir_real/pre-push" orig expected oabs f name
    if [ -L "$ghook" ] || [ ! -f "$ghook" ] || [ ! -x "$ghook" ] \
      || ! head -n 3 "$ghook" 2>/dev/null | grep -qF "$MARKER"; then
      echo "open: $top (no executable guard pre-push hook)" >&2
      ok=0
    else
      orig="$(sed -n 's/^# sdlc:orig-hooks-path //p' "$ghook" | head -n 1)"
      if [ -z "$orig" ]; then
        echo "open: $top (guard pre-push missing its recorded original; re-run apply)" >&2
        ok=0
      else
        case "$orig" in
          */sdlc-guard-hooks | sdlc-guard-hooks)
            echo "open: $top (guard pre-push chains to itself; reset core.hooksPath and re-apply)" >&2
            ok=0
            ;;
        esac
        expected="$(hook_script "$orig")"
        if ! printf '%s\n' "$expected" | cmp -s - "$ghook"; then
          echo "open: $top (guard pre-push modified; re-run apply)" >&2
          ok=0
        fi
        oabs=""
        case "$orig" in
          /*) oabs="$orig" ;;
          *) oabs="$top/$orig" ;;
        esac
        if [ -d "$oabs" ]; then
          for f in "$oabs"/*; do
            [ -f "$f" ] || continue
            name="$(basename "$f")"
            case "$name" in
              pre-push | *.sample) continue ;;
            esac
            if [ ! -f "$guarddir_real/$name" ] || [ ! -x "$guarddir_real/$name" ]; then
              echo "open: $top (missing or non-executable shim for $name; re-run apply)" >&2
              ok=0
            fi
          done
        fi
        # Every guard-dir file except pre-push must byte-match a shim for a
        # current original hook; anything else is orphaned or tampered.
        local gf gname
        for gf in "$guarddir_real"/*; do
          [ -f "$gf" ] || continue
          gname="$(basename "$gf")"
          [ "$gname" = "pre-push" ] && continue
          if [ ! -f "$oabs/$gname" ]; then
            echo "open: $top (orphaned shim $gname; re-run apply)" >&2
            ok=0
          else
            expected="$(shim_script "$(shell_escape "$orig")/$(shell_escape "$gname")")"
            if ! printf '%s\n' "$expected" | cmp -s - "$gf"; then
              echo "open: $top (shim $gname modified; re-run apply)" >&2
              ok=0
            fi
          fi
        done
      fi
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
