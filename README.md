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

Runtime target: Node.js 22, plain ESM JavaScript with JSDoc and `// @ts-check`.
No build step or runtime dependencies. Vitest is the only development dependency.

```sh
  npm ci
  npm test
```

CI uses Node.js 22 and npm bundled with that Node release; `package-lock.json`
pins test dependencies. No pnpm requirement. Host validation versions are recorded
in the pull request rather than implied to match the target runtime.

## Layout and next owners

- `bin/sdlc`, `src/cli.js`, `src/lib/json.js`, `src/commands/status.js`: T2 CLI core.
- `src/commands/token.js`, `docs/worker-token.md`: T3a worker identity tooling.
- `src/commands/pr.js`, `src/lib/github.js`: T4 PR tooling.
- `src/commands/setup-repo.js`, `templates/repo/`, `rules/`: T5 adoption kit.
- `image/`, `image.lock`, `recipes/mac-docker/entrypoint.sh`: T6 container image.
- `.github/workflows/`, `src/commands/ci.js`: T7 reusable gate.
- `src/commands/proof.js`, `proofs/`, `docs/requires.md`: requirement proof recording (`sdlc proof run`/`verify`/`summary`). The JAM-350 `sdlc:requires` / containment gate is retired; see `patches/retire-containment/README.md`.
- `recipes/mac-docker/`, `src/commands/recipe.js`, `orca.yaml`: T8 recipe.
- `skills/{worker,bot,shared,interactive}/`: agent skills, grouped by audience. `skills/manifest.yaml` is the only place that says which agent gets which skill; `sdlc skills link [--check|--repair] [--adopt]` makes the per-agent symlinks (Claude Code `~/.claude/skills`, Pi `~/.pi/agent/skills`, Antigravity `~/.gemini/config/skills`, bot skill folders). The patricia-clancey and project-manager bot skill folders stay empty until a need shows up.
- `skills/worker/sdlc-build/SKILL.md`: T9 worker skill. `skills/worker/review-agent-pr/SKILL.md`: Orca PR review loop.
- `bin/sync-main.sh`: run by an Orca automation precheck inside the clean checkout `~/agent-tools-main`; fast-forwards main, `npm ci` (or `pnpm install --frozen-lockfile --prod`) if a lockfile changed, `sdlc skills link --repair`. Always exits 1 so no model run starts; failures land in `.sync-error`.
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

negative demo: out of scope edit
