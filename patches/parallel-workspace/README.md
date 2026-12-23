# Admin patch: `--target workspace` for `bin/lib/start-agent.mjs` (JAM-392)

`bin/**` is image code and a locked path for builder PRs, so the
`--target workspace` launcher support is delivered here as an admin patch
instead of a direct edit. The builder PR (`src/commands/recipe.js`,
`src/commands/worker.js`, `test/parallel-proof-context.test.js`) is complete
without it; this patch only changes the host launcher.

## What the patch adds

- `WORKSPACE_TARGET` (`"workspace"`), `WORKSPACE_RECIPE_ID`
  (`"mac-docker"`) and `WORKSPACE_RECIPE_ARGS` (default `null`):
  `WORKSPACE_RECIPE_ARGS` is the single recipe-selection argument pair for
  `orca orchestration worker-start`. It defaults to `null` — fail closed —
  because the bundled Orca CLI (1.4.316) documents `--environment` as a saved
  paired-server selector, not a recipe id, so no flag is guessed.
- `workspaceLauncherEnv(options, env)`: starts from `launcherEnv(env)`,
  additionally strips `GH_TOKEN` and `GITHUB_TOKEN`, and sets `SDLC_TICKET`,
  canonical `SDLC_REPO` and a safe default `ORCA_VM_INSTANCE_ID`
  (`workspaceInstanceId(ticket)` from `src/commands/recipe.js`).
- `planWorkerStart` with `--target workspace`: refuses model/agent/effort
  overrides and invalid/missing tickets; while `WORKSPACE_RECIPE_ARGS` is
  `null` it throws an explicit unsupported error instead of planning a
  command; once a verified `[flag, value]` pair is set (flag starts with `--`,
  is never `--environment` or `--on`, value is `WORKSPACE_RECIPE_ID`), it
  returns
  `orca orchestration worker-start <flag> mac-docker --worktree new-child --repo <repo> --agent pi --model opencode/glm-5.3 --effort medium --item <n> --spec-file <path> [--name <name>]`
  (no `--on`, no `--setup`).
- `main()` with `--target workspace`: skips `readMarker`, `environment list`,
  `docker inspect` and `repo list`, resolves the canonical repo from
  `ALLOWED_REPOS`, passes `dependencies.recipeArgs ?? WORKSPACE_RECIPE_ARGS`
  into `planWorkerStart` (failing closed before spawning while it is unset),
  and spawns Orca with `workspaceLauncherEnv`. `--target sdlc-computer`
  keeps its existing behavior and prints a deprecation warning to stderr.
  The `host` target is unchanged.

## Apply order

1. Merge the builder PR for JAM-392 (recipe concurrency cap, prune, workspace
   labels, `SDLC_TICKET` forwarding, this patches directory).
2. Apply this patch to `bin/lib/start-agent.mjs` on a clean checkout of `main`
   (`git apply patches/parallel-workspace/bin-start-agent.patch`; verify with
   `git apply --check` first) and commit as an admin change.

## Two-stage image landing

`.github/workflows/image.yml` triggers on every push to `main` and on PRs
touching `bin/**` or `src/**`, so Stage 1 — the ordinary merge of the patched
`bin/lib/start-agent.mjs` to `main` — triggers `image.yml`, which publishes
`ghcr.io/jamesmillerblog/agent-tools/sdlc:sha-<commit>`. Stage 2 is the admin
digest bump of `image.lock` (and any workflow pin) to the new
`sha256:<digest>`. After landing, smoke-test two parallel
`bin/start-agent --target workspace` workers on two test tickets and verify
each container's own `/run/sdlc/proof-context.json` and clean destroy on
workspace removal before retiring `sdlc-computer`.

## Host verification before Stage 1 (required)

The bundled Orca CLI in the builder container (1.4.316) documents
`orchestration worker-start --environment <selector>` as selecting a *saved
paired Orca server* (id or name, `local`, or a WSL relay) — not a recipe id
from `orca.yaml` `environmentRecipes`. No `--recipe`-style flag exists on
`worker-start` or `worktree create` in that version; recipes are picked by the
Orca composer ("Run on") reading the primary checkout's `orca.yaml`. That is
why `WORKSPACE_RECIPE_ARGS` ships as `null` and `--target workspace` fails
closed. Before enabling Stage 1, run exactly these commands on the host Mac:

```sh
orca orchestration worker-start --help
orca worktree create --help
```

- If the host Orca exposes a dedicated recipe-selection flag (for example
  `--recipe <id>`), set the single constant in the patched
  `bin/lib/start-agent.mjs` to
  `WORKSPACE_RECIPE_ARGS = Object.freeze(["--recipe", WORKSPACE_RECIPE_ID])`
  (substituting the verified flag name) before applying Stage 1.
- If the host Orca does not yet expose a CLI recipe-dispatch flag, keep
  `WORKSPACE_RECIPE_ARGS = null` (fail closed) and dispatch parallel
  workspaces via `sdlc worker start` or the Orca composer (`orca.yaml`
  `mac-docker` recipe) until Orca adds CLI recipe dispatch.
