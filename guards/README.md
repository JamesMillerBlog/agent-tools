# CP4 / JAM-354: host tool guards

**Not installed automatically. Review the dry-run before applying.** No host credentials are read. No shell command from a tool payload is executed by these guards.

## Policy

`policy.mjs` supplies one implementation for all clients. `decide()` is a pure function over a filesystem snapshot; `checkHostGuard()` resolves that snapshot using realpath, the OS account home, and the adapter process environment.

On the host, **every tool** is denied when the session cwd is within `~/orca/workspaces`, including that root itself. This intentionally denies reads, edits, MCP, arbitrary custom tools, `gh`, and `git push`; it is not a command blacklist. `cd /tmp && git push`, `git -C`, aliases, functions, `env`, interpreters, and malformed shell syntax cannot bypass an unconditional denial. No shell parser is necessary, and no unrecognized syntax is allowed inside scope. Even `echo` is denied. Tool input `cwd`, `HOME`, or `SDLC_CONTAINER` cannot override session scope.

Both lexical and canonical cwd/root boundaries are checked. A symlink outside pointing into a child is denied; a symlink inside pointing outside is also conservatively denied. Missing directories use the nearest real parent. `..` is resolved with OS symlink semantics, not only string-prefix matching. Prefix lookalikes (`workspaces-other`) are outside scope.

Exceptions:

- `SDLC_CONTAINER=1` in the **agent process environment**, not tool arguments. Standard recipe container paths (`/work/...`) are also outside the host root. Other marker values do not exempt.
- Canonical `~/Documents/Second Brain/**`, including workspace symlinks to that vault.
- Registered linked Git worktrees whose canonical common Git directory is that vault's `.git`, with a matching Git worktree backpointer. Project names such as `second-brain` alone never exempt. Existing subdirectories inherit the exemption.
- All other cwd paths, including bot home folder and ordinary human terminals, are unchanged. Commands originating outside scope remain unchanged even if they contain `cd` or `git -C` targeting a child; this is a **session-cwd guard**, not an OS command firewall.

## Review / install

Use a **permanent Node 22 installation**, not a temporary test runtime:

```sh
node guards/install.mjs --dry-run --node /absolute/permanent/path/to/node > /tmp/cp4-install.diff
```

Default is also dry-run. Output is a complete unified diff for runtime files, Claude settings, Pi extension files, and Antigravity hooks. Existing unrelated hooks/settings are retained. Invalid configuration aborts before any writes, without printing its contents. Existing files' full diffs may contain unrelated private settings: review locally; do not upload the installation diff.

Only Patricia/James should run, after reviewing:

```sh
node guards/install.mjs --apply --node /absolute/permanent/path/to/node
```

`--home /absolute/fixture-home` supports isolated testing. `--apply --dry-run` is rejected. Apply is repeatable and produces no changes on a second identical run. Keep private backups before applying: apply is not transactional across files. The runtime and extension copies must remain user-owned and outside child workspaces. Do not apply from an unreviewed branch.

Installed layout:

- `~/.local/share/sdlc-host-guard/{policy.mjs,hook.mjs,antigravity.sh}`
- `~/.claude/settings.json`: wildcard `PreToolUse`, exit **2** denies, exit **0** passes through. See `claude-settings.snippet.json`.
- `~/.pi/agent/extensions/sdlc-host-guard/{index.js,policy.mjs}`: every `tool_call` gets `{block:true,reason}` inside scope. `user_bash` (`!`/`!!`) returns blocked exit **2**, so it cannot provide an alternate execution path. Reload/restart Pi after installation. The extension uses supported JS directory discovery; no package dependency is needed.
- `~/.gemini/config/hooks.json`: native named wildcard `PreToolUse`. See `antigravity-hooks.snippet.json`. Input uses `toolCall.name`, `toolCall.args.CommandLine`, and authoritative `cwd`; `workspacePaths` is a conservative fallback when cwd is empty. Native deny protocol is **exit 0** with `{"decision":"deny","reason":"..."}`. Outside scope output is `{}` to preserve normal permission processing.

Snippet commands assume `node` is on PATH. The installer emits absolute, shell-quoted Node and runtime paths instead. No live configuration is changed during tests or dry-run.

To roll back, remove only the added Claude hook entry, Antigravity `sdlc-host-guard` entry, and Pi `sdlc-host-guard` extension directory; restart clients. Restore saved configuration if other changes were made.

## Antigravity research and enforcement limits

Official documentation fetched directly on 2026-12-20:

- https://antigravity.google/docs/hooks/ (machine-readable https://antigravity.google/docs/hooks.md)
- https://code.claude.com/docs/en/hooks (machine-readable https://code.claude.com/docs/en/hooks.md)
- Pi installed `docs/extensions.md`, `docs/configuration.md`, `docs/settings.md`, extension examples and `dist/core/extensions/types.d.ts`.

Antigravity **does have native deterministic PreToolUse hooks** in current documentation, including the standalone IDE. Advisory rules are not used here. Its user/workspace hooks **fail open** on nonzero exits, missing executables, invalid JSON, and timeout. `antigravity.sh` converts a missing Node runtime, missing module, or Node failure into valid exit-0 JSON denial. It cannot catch its own removal, shell failure, outer hook timeout, client disabling hooks, or a build lacking documented support. **Organization-required PreToolUse hooks are documented as fail-closed; use those, or enforce container-only launch plus host worker detection, for a stronger boundary.** Confirm the installed Antigravity build loads this native global schema and actually denies a harmless tool before treating deployment as proven. No live Antigravity UI execution was claimed by fixture tests.

Search provider returned HTTP 402 (depleted credits); official public docs were fetched successfully instead. No invented hook mechanism or rules-only substitute.

These integrations constrain agent tool dispatch, not arbitrary programs launched outside clients, already-running background jobs, shell aliases in human terminals, extension internals executing code directly, disabled hooks/extensions, or a malicious process with the same OS user. `SDLC_CONTAINER` is an operational marker, not container attestation. Trusted process configuration must not set it on a host agent. Credentials, filesystem permissions, contained launch, and host-worker detection remain separate layers. Symlink changes between check and use remain a filesystem race; blanket denial within child cwd avoids command-level TOCTOU claims but is not an OS sandbox.

## Tests / proof

```sh
npm test -- test/host-guards.test.js
npm test
```

Use Node 22 (`package.json` supported engine). Matrix covers scoped/outside/bot/vault/container paths, all tool names, shell tricks and cd chains, symlink entry/escape, registered vault worktrees, malformed payloads, subprocess exit codes, Pi event responses, Antigravity runtime failure fallback, and installer dry-run/apply/idempotency in disposable homes. Real commands and exit codes are recorded in `/tmp/proof-cp4.md` by the worker, not inferred from prose.
