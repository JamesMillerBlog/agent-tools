# Agentic SDLC shared tools

S0 walking skeleton for [JAM-335](https://linear.app/jamesmiller/issue/JAM-335).
Shared CLI, reusable workflows, container image, recipes and skills live here.
Repository-specific adoption files stay in each consumer repository.

## Status

Skeleton only. Empty files reserve planned paths; they do not implement commands,
recipes, image builds, rules or adoption templates. `bin/sdlc` fails closed with
exit code 2 until S0-T2 replaces it. Do not run placeholder shell/config files.
`image.lock` intentionally has no digest until S0-T6 builds an image.
No license is granted by this skeleton.

Runtime target: Node.js 22 (>=22.18). Source is migrating to strict, erasable-syntax
TypeScript that Node runs directly: no build step, `pnpm typecheck` runs `tsc --noEmit`.
`src/lib/*.ts` are converted; the rest follows. No runtime dependencies.

```sh
  pnpm install --frozen-lockfile --ignore-scripts
  pnpm test
```

pnpm is the only package manager: `packageManager` pins `pnpm@10.33.2` and
`pnpm-lock.yaml` pins dependencies. CI and the image use Node.js 22 (`engines`
is `>=22.18 <23`). Install `sdlc` by cloning this repository and symlinking
`bin/sdlc` into a directory on `PATH` (`ln -s "$PWD/bin/sdlc" <dir>/sdlc`).
Do not install it as a package dependency (never from inside `node_modules`):
the later TypeScript sources cannot load from there. Host validation versions are recorded
in the pull request rather than implied to match the target runtime.

## Layout and next owners

- `bin/sdlc`, `src/cli.js`, `src/lib/json.ts`, `src/commands/status.js`: T2 CLI core.
- `src/commands/token.js`, `docs/worker-token.md`: T3a worker identity tooling.
- `src/commands/pr.js`, `src/lib/github.ts`: T4 PR tooling.
- `src/commands/setup-repo.js`, `templates/repo/`, `rules/`: T5 adoption kit.
- `image/`, `image.lock`, `recipes/mac-docker/entrypoint.sh`: T6 container image.
- `.github/workflows/`, `src/commands/ci.js`: T7 reusable gate.
- `recipes/mac-docker/`, `src/commands/recipe.js`, `orca.yaml`: T8 recipe.
- `skills/sdlc-build/SKILL.md`: T9 worker skill.
- `grant-page/`: S3 placeholder, no server or signing implementation.
- `test/fixtures/`, `test/golden/`: later test fixtures and golden outputs.

## Repository and review policy

Repository starts private, with branch deletion after merge enabled and auto-merge
disabled. GitHub's README initialization creates the initial `main` commit;
all subsequent work targets pull requests. Workers never merge or push to main.
James merges the dependent S0 stack manually using merge commits, not squash.

A public repository such as `blog` cannot call reusable workflows in this private
repository. Visibility and private Actions/package sharing require later human
decisions; this skeleton does not configure consumer access or claim integration.
REQ-TOOLS-01 receives layout groundwork; REQ-REPO-02 receives the shared home only,
not proof of the later seven-path blog adoption or reusable workflow implementation.

Workflow files go in the final commit. If GitHub refuses that push because James's
credential lacks workflow scope, the PR documents pending workflow text and CI is
blocked until J0 (`gh auth refresh -h github.com -s workflow,read:packages`).
No credential is copied into a container or committed here.
