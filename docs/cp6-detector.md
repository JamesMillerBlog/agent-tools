# CP6 / JAM-356: host-workspace agent detector

`scripts/cp6-detect.mjs` is a **script-only** detector (Node, zero dependencies,
no model call, no network) that lists agents running in repo child workspaces
and flags the ones running on host/local. It exists so an Orca automation can
skip the model run entirely when everything is where it should be, and so a
human (Patricia) is told about misplaced agents by the caller, never by the
script itself.

## What counts as a violation

For every workspace in `orca worktree ps --json` and every agent entry in it
(including finished entries unless `--ignore-done` is set):

| Where the agent runs | Verdict |
| --- | --- |
| A paired container computer: environment named `sdlc-computer`, or any environment whose name starts with `sdlc-` | allowed |
| Host/local, in a **repo child workspace** (a git worktree of a repo project that is not its main checkout) | **violation** |
| Bot home folder (the `folder` workspace a bot is created with under Orca's bots directory), or any non-repo folder workspace | not a violation |
| A repo's main worktree on the host | not a violation (only child workspaces are) |

## Exit codes

| Code | Meaning | Output |
| --- | --- | --- |
| `0` | no non-ignored violations | nothing at all (silent) |
| `10` | violations found | one JSON report on stdout |
| `2` | tool error: the Orca CLI failed or emitted unparsable JSON | one-line reason on stderr |

Exit 2 is fail-closed: a broken `orca` command can never look like a clean
pass. The script never messages anyone itself — the caller (an Orca
automation) is responsible for telling Patricia.

## Running it

```sh
node scripts/cp6-detect.mjs                 # dry-run: report only
node scripts/cp6-detect.mjs --enforce       # actually stop violations
node scripts/cp6-detect.mjs --ignore-done   # ignore finished entries, report active/unknown ones
node scripts/cp6-detect.mjs --allow agent-tools/cp6-detector   # allowlist a path substring
node scripts/cp6-detect.mjs --help
```

### As an automation precheck

Run it **without** `--enforce` before any step that would invoke a model.
For an observe-only wrapper, pass `--ignore-done` so finished host agents do
not trigger a model run or notification; keep enforcement a separate action.

```sh
node scripts/cp6-detect.mjs --ignore-done
case $? in
  0)  ;;                       # clean: skip the misplacement conversation entirely
  10) ;;                       # report to Patricia, do not start the model run
  *)  ;;                       # tool error: treat as failure, never as a pass
esac
```

The exit code alone is enough for automation; exit 0 guarantees no
non-ignored violations. With `--ignore-done`, done-only entries exit 0 silently,
so the wrapper can skip the model run. Tool errors still exit 2, even if all
visible entries are done. Because exit 0 prints nothing, the precheck adds no
noise to logs. `--enforce` is for a separate cleanup action, after a human or
the automation has decided to fence the stray dispatches: it runs
`orca orchestration worker-stop --dispatch <id> --json` for each violation
(and only those), and the report's `stop` field says per violation whether it
was `stopped`, `stop-failed` (check manually), or `no-dispatch-id` (no
orchestration dispatch to stop — a stray terminal; close it by hand).

## Expected output

Dry run with one violation (a pi agent on the host in a repo child workspace):

```json
{
  "cp6": "host-workspace-detector",
  "ticket": "JAM-356",
  "enforce": false,
  "violations": [
    {
      "workspace": "/home/agent/orca/workspaces/agent-tools/feat-x",
      "repo": "agent-tools",
      "agent": "term_...",
      "agentType": "pi",
      "state": "working",
      "dispatchId": "ctx_...",
      "stop": "dry-run"
    }
  ],
  "lines": [
    "VIOLATION workspace=... agent=term_... dispatch=ctx_..."
  ]
}
```

`lines` carries one line per violation (workspace, agent, dispatch id) for
grep-friendly logs; `violations` is the machine-readable form. No violations:
exit 0, no bytes on stdout or stderr.

## Ignoring finished agents

`--ignore-done` skips only otherwise-violating entries whose agent `state`
is exactly `done` (finished, nothing running). Unknown, missing, differently
cased, or whitespace-suffixed states remain violations: fail closed.
Filtering happens before enforcement, so `--enforce --ignore-done` never calls
`worker-stop` for an ignored done entry.

With the flag, exit-10 JSON includes numeric `ignoredDone`, counting skipped
done entries; `violations` and `lines` contain only the remaining entries.
For example, one done entry plus one working entry produces `ignoredDone: 1`
and one violation. Allowed environments, main worktrees, folders, and
allowlisted paths do not contribute to this count. Without the flag, done
entries remain violations and the existing JSON shape is unchanged.

When only done entries exist, stdout and stderr stay empty (there is no JSON
report). Programmatic callers of `cp6Detect({ ignoreDone: true })` can read
`ignoredDone` on the successful return object, including the silent exit-0
case. Tool-error results retain their existing shape and exit code.

## Allowlisting

Two mechanisms, both substring matches on the workspace path, and both
repeatable/combinable:

- `--allow <substring>` on the command line (repeat the flag for several).
- `CP6_ALLOW` environment variable, comma-separated.

```sh
node scripts/cp6-detect.mjs --allow agent-tools/cp6-detector --allow /scratch
CP6_ALLOW='agent-tools/cp6-detector' node scripts/cp6-detect.mjs
```

Allowlist a whole project with its path prefix (`--allow workspaces/agent-tools/`)
or one workspace with the full path. Keep allowlists narrow: every entry is a
place where a host agent will no longer be flagged.

## Tests

`test/cp6-detect.test.js` (vitest) stubs the Orca CLI through an injected
runner — no real Orca, no subprocess in tests. It covers: host worker in a
repo child workspace (exit 10 + JSON), the same on `sdlc-computer` and on any
`sdlc-*` environment (exit 0 silent), bot home folder and non-repo folder
(not violations), `--enforce` stopping exactly the violating dispatch, CLI
error or unparsable JSON (exit 2), and that the script imports no model SDK
and contains no network call. Additional cases cover done-only silence and
counts, mixed-state JSON, opt-in/backward compatibility, exact-state matching,
fail-closed tool errors with the flag, and enforcement never stopping ignored
entries.
