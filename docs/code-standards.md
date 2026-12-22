# Code Standards Gate (`sdlc check`)

This repository uses a five-tool, ratchet-based code standards gate designed for incremental migration from plain JavaScript (`// @ts-check` + JSDoc) to strict TypeScript.

## Tools

Each tool is executed by `sdlc check` in its own subprocess via `execFile` without a shell, using pinned `devDependencies` from `package.json`:

| Tool | Config | What it checks |
| --- | --- | --- |
| **TypeScript (`tsc`)** | `tsconfig.json` | Strict type checking across `src`, `bin`, `relay`, `scripts`, and `test` with `allowJs`, `checkJs`, `strict`, `noEmit`, `module: "nodenext"`, and `target: "ES2023"`. |
| **ESLint + `typescript-eslint`** | `eslint.config.js` | Recommended `typescript-eslint` rules, `@typescript-eslint/no-unused-vars` (ignoring `_`-prefixed names), and `@typescript-eslint/no-floating-promises` in `src/`. |
| **Prettier** | `.prettierrc` | Consistent formatting (`singleQuote: true`, `semi: true`, `trailingComma: "all"`, `printWidth: 100`). Existing formatting drift is recorded in the baseline rather than mass-reformatted in S1. |
| **dependency-cruiser** | `.dependency-cruiser.cjs` | Architecture boundaries: `src/lib/` must not import `src/commands/`; no circular dependencies; non-test code must not import from `test/`; `bin/` may import from `src/`. |
| **knip** | `knip.json` | Unused files, exports, types, and dependencies starting from entry points `bin/*`, `src/cli.js`, `src/commands/*.js`, `relay/*.acceptance.mjs`, and `test/**/*.test.{js,mjs,ts}`. |

## How the Ratchet Works

Existing violations are recorded in `checks/baseline.json` as per-check, per-file integer counts:

```json
{
  "version": 1,
  "checks": {
    "tsc": { "src/example.js": 2 },
    "eslint": {},
    "prettier": {},
    "dependency-cruiser": {},
    "knip": {}
  }
}
```

When `sdlc check` runs:

- **Fails (exit `1`)** if any file has **more** violations than recorded in `checks/baseline.json`, or if a **new** file (absent from the baseline for that check) has any violation.
- **Passes (exit `0`)** if every file's count is less than or equal to the baseline. If any count decreased or cleared, `sdlc check` prints a note recommending `sdlc check --update-baseline`.
- **Usage error (exit `2`)** for unknown flags or missing `--base` values.

### Commands

```sh
# Run all five checks against checks/baseline.json
bin/sdlc check

# Machine-readable JSON envelope ({ ok, command, data, errors })
bin/sdlc check --json

# Skip checks on docs-only diffs relative to a base ref
bin/sdlc check --base origin/main

# Lower baseline counts after fixing violations (refuses to raise any count)
bin/sdlc check --update-baseline
```

`--update-baseline` is strictly monotonic: it refuses (exit `1`, leaving `checks/baseline.json` untouched) if any file has more violations than the baseline or if a new file has any violation.

## Converting a File to Strict TypeScript (S3)

Migration happens module by module without blocking feature work:

1. Pick a single module (start with leaf helpers in `src/lib/` that have few or zero `tsc` errors).
2. Rename the file from `.js` to `.ts` (updating internal imports only where required by `nodenext` resolution).
3. Replace JSDoc type annotations with native TypeScript syntax.
4. Keep `strict: true` clean for that file with zero `any` escapes unless documented with a brief reason.
5. Run `npm test` and `bin/sdlc check`.
6. When violation counts drop, run `bin/sdlc check --update-baseline` and commit the lowered `checks/baseline.json`.

## Protecting Configs and Adding CI (S2 Admin Patches)

Slice S1 does **not** touch locked paths (`.github/workflows/**`, `.sdlc/protected-paths`, etc.). Stage 2 (S2) delivers admin patches under [`patches/ts-gate-s2/`](../patches/ts-gate-s2/README.md):

1. **`01-protected-paths.patch`** (`.sdlc/protected-paths`): adds entries for:
   - `tsconfig.json`
   - `eslint.config.js`
   - `.prettierrc`
   - `.dependency-cruiser.cjs`
   - `knip.json`
   - `checks/baseline.json`
2. **`02-sdlc-check-job.patch`** (`.github/workflows/self-gate.yml`): adds the `sdlc / check` job with minimal `permissions: { contents: read }`. It is **off by default** unless the PR base commit contains `.sdlc/code-standards` with strict JSON `{ "enabled": true }` (already protected by `.sdlc/**`). A reference snippet for caller repositories' `.github/workflows/sdlc.yml` is provided in `patches/ts-gate-s2/sdlc-check-job.yml.fragment`.
3. **`package-lock.json` change policy** (`src/lib/lockfile-policy.js`): `package-lock.json` is intentionally not unconditionally locked in `.sdlc/protected-paths`. Instead, the `check` job reads `src/lib/lockfile-policy.js` from the trusted base commit and requires any changed `package-lock.json` (root or nested) to be paired with a change to `package.json` in the same directory.

Once validated on a few PRs, mark `sdlc / check` as a required check in branch protection.

## Note on Install Safety

Dependencies added in S1 (`typescript`, `eslint`, `typescript-eslint`, `prettier`, `dependency-cruiser`, `knip`) are pinned to exact versions in `package.json` and resolved from `https://registry.npmjs.org/`. Installs in S1 were executed with `--ignore-scripts`. Note that `dependency-cruiser` is pinned to `16.10.4` because newer major versions reject Node 23.x while `16.10.4` supports both Node 22 (repo engine) and Node 23.
