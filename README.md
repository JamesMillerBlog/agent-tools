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

Runtime target: Node.js 22 (`engines` is `>=22.18 <23`). Source is migrating to strict,
erasable-syntax TypeScript with no build step. `pnpm typecheck` runs `tsc --noEmit`;
`src/lib/*.ts` are converted and the rest follows.

`tsx` is a runtime dependency. Node refuses to strip types from files under
`node_modules`, so `bin/sdlc` registers tsx's ESM loader (`tsx/esm/api`) before it
imports the sources. That keeps `sdlc` installable the normal way, including from git
and under `node_modules`. Tests and `tsc` do not need it.

```sh
  pnpm install --frozen-lockfile --ignore-scripts
  pnpm test
```

pnpm is the only package manager: `packageManager` pins `pnpm@10.33.2` and
`pnpm-lock.yaml` pins dependencies. The published file set is limited by `files`
in `package.json`. Host validation versions are recorded
in the pull request rather than implied to match the target runtime.

## Code standards

`sdlc check [--only <name,...>] [--json]` runs strict `tsc`, ESLint (`typescript-eslint` strictTypeChecked), Prettier and a coverage floor with the shared presets in `presets/`. It is opt-in per repository: without `.sdlc/check.json` it reports `not opted in` and exits 0. A repo may only tighten the presets through `.sdlc/check.json`; `sdlc check` rejects any loosening (lower coverage, preset rules changed, a looser tsconfig). `sdlc ci gate` runs the same checks as its `code-standards` row.

## Layout and next owners

- `bin/sdlc`, `src/cli.ts`, `src/lib/json.ts`, `src/commands/status.ts`: T2 CLI core.
- `src/commands/token.ts`, `docs/worker-token.md`: T3a worker identity tooling.
- `src/commands/pr.ts`, `src/lib/github.ts`: T4 PR tooling.
- `src/commands/setup-repo.ts`, `templates/repo/`, `rules/`: T5 adoption kit.
- `image/`, `image.lock`, `recipes/mac-docker/entrypoint.sh`: T6 container image.
- `.github/workflows/`, `src/commands/ci.ts`: T7 reusable gate.
- `recipes/mac-docker/`, `src/commands/recipe.ts`, `orca.yaml`: T8 recipe.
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
