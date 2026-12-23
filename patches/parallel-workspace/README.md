# Admin patch: `--target workspace` for `bin/lib/start-agent.mjs` (JAM-392)

`bin/**` is image code and a locked path for builder PRs, so the
`--target workspace` launcher support is delivered here as an admin patch
instead of a direct edit. The builder PR (`src/commands/recipe.js`,
`src/commands/worker.js`, `test/parallel-proof-context.test.js`) is complete
without it; this patch only changes the host launcher.

## What the patch adds

- `WORKSPACE_TARGET` (`"workspace"`) and `workspaceLauncherEnv(options, env)`:
  starts from `launcherEnv(env)`, additionally strips `GH_TOKEN` and
  `GITHUB_TOKEN`, and sets `SDLC_TICKET`, `SDLC_REPO` and a safe default
  `ORCA_VM_INSTANCE_ID` (`workspaceInstanceId(ticket)` from
  `src/commands/recipe.js`).
- `planWorkerStart` with `--target workspace`: refuses model/agent/effort
  overrides and invalid/missing tickets, selects `config.container.workers`
  (Pi / `opencode/glm-5.3` / medium), skips the computer proof marker and
  computer-local repo id, and returns
  `orca orchestration worker-start --environment mac-docker --worktree new-child --repo <repo> --agent pi --model opencode/glm-5.3 --effort medium --item <n> --spec-file <path> [--name <name>]`
  (no `--on`, no `--setup`).
- `main()` with `--target workspace`: skips `readMarker`, `environment list`,
  `docker inspect` and `repo list`, and spawns Orca with
  `workspaceLauncherEnv`. `--target sdlc-computer` keeps its existing behavior
  and prints a deprecation warning to stderr. The `host` target is unchanged.

## Apply order

1. Merge the builder PR for JAM-392 (recipe concurrency cap, prune, workspace
   labels, `SDLC_TICKET` forwarding, this patches directory).
2. Apply this patch to `bin/lib/start-agent.mjs` on a clean checkout of `main`
   (`git apply patches/parallel-workspace/bin-start-agent.patch`; verify with
   `git apply --check` first) and commit as an admin change.

## Two-stage image landing

This patch touches host launcher code only; no image rebuild is required for
the launcher itself. Stage 1 is the ordinary merge of the patched
`bin/lib/start-agent.mjs` to `main`. If a later change touches image code
(`image/**` or the container entrypoint), Stage 1 additionally triggers
`.github/workflows/image.yml`, which publishes
`ghcr.io/jamesmillerblog/agent-tools/sdlc:sha-<commit>`, and Stage 2 is the
admin digest bump of `image.lock` (and any workflow pin) to the new
`sha256:<digest>`. After landing, smoke-test two parallel
`bin/start-agent --target workspace` workers on two test tickets and verify
each container's own `/run/sdlc/proof-context.json` and clean destroy on
workspace removal before retiring `sdlc-computer`.

## Open question for the admin landing (verified in-container)

The bundled Orca CLI in the builder container (1.4.316) documents
`orchestration worker-start --environment <selector>` as selecting a *saved
paired Orca server* (id or name, `local`, or a WSL relay) — not a recipe id
from `orca.yaml` `environmentRecipes`. No `--recipe`-style flag exists on
`worker-start` or `worktree create` in that version; recipes are picked by the
Orca composer ("Run on") reading the primary checkout's `orca.yaml`. If
`--environment mac-docker` is rejected by the host Orca, adjust the single
`"--environment", "mac-docker"` pair in the patched `planWorkerStart` (and the
matching REQ-PAR-6 expectation) before Stage 1.
