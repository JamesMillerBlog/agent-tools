# OpenCode Go Endpoint Admin Patch (JAM-412)

Ticket: [JAM-412](https://linear.app/james-miller-home-lab/issue/JAM-412)

## Purpose

Switch Pi+GLM (`opencode/glm-5.3`) from the pay-as-you-go OpenCode Zen endpoint (`https://opencode.ai/zen/v1`) to the OpenCode Go endpoint (`https://opencode.ai/zen/go/v1`) with no Zen pay-as-you-go fallback configured (OpenCode handles Go-to-balance fallback server-side).

This bundle patches two files atomically because `bin/**` is a locked image-code path and `test/computer.test.js` directly imports `../bin/lib/computer-provider.mjs`:

1. `bin/lib/computer-provider.mjs` — exports `OPENCODE_GO_BASE_URL = "https://opencode.ai/zen/go/v1"`, uses it in `providerConfig.providers.opencode.baseUrl`, and adds a `legacyZenConfig` upgrade path so existing `sdlc-computer` containers migrate cleanly from the prior Zen `models.json`.
2. `test/computer.test.js` — imports `OPENCODE_GO_BASE_URL` and asserts that `models.json` uses `OPENCODE_GO_BASE_URL` (`"https://opencode.ai/zen/go/v1"`).

Bundling both files keeps Stage 1 CI green before landing and keeps `knip` clean (no unused export warning for `OPENCODE_GO_BASE_URL`) after landing.

## Apply Order (Stage 2 Admin Landing)

Run on a clean checkout of `main` after Stage 1 merges:

```sh
git apply --check patches/opencode-go/computer-provider.patch
git apply patches/opencode-go/computer-provider.patch
```

## Verification

```sh
npx vitest run test/opencode-go-url.test.js test/computer.test.js
npm test
```

## Operational Refresh

After Stage 2 merges:

1. Refresh the existing `sdlc-computer` container so `/opt/sdlc-orca/computer-provider.mjs` and `/home/agent/.pi/agent/models.json` pick up the new endpoint (re-run `computer-provider.mjs` / `container-computer.mjs create` or `prove`).
2. Rebuild/publish the `sdlc` Docker image when convenient so `/opt/agent-tools/bin/lib/computer-provider.mjs` matches `main`.
3. Confirm `/home/agent/.pi/agent/models.json` inside `sdlc-computer` contains `"baseUrl":"https://opencode.ai/zen/go/v1"`, run a real `opencode/glm-5.3` turn, and verify usage on `https://opencode.ai/inference/go/v1/usage`.

## Rollback

- Before committing Stage 2:
  ```sh
  git checkout -- .
  ```
- After committing Stage 2:
  ```sh
  git revert <stage-2-commit-sha>
  ```
  Then re-run `computer-provider.mjs` (or recreate the container) to restore the prior `models.json`.
