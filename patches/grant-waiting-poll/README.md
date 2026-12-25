# Grant Waiting Poll Admin Patch Bundle (JAM-415)

Ticket: [JAM-415](https://linear.app/james-miller-home-lab/issue/JAM-415)

This admin patch bundle updates the locked GitHub Actions workflows so the native
`sdlc / grant-valid` job in `.github/workflows/self-gate.yml` polls every 30 s for
up to 6 h (`timeout-minutes: 360`, internal cap `355` min) on ungranted PRs, showing
as **waiting (`in_progress`, yellow)** instead of failing immediately.

To prevent infinite re-polling after timeout or junk-comment runner DoS,
`.github/workflows/grant-valid.yml` pre-checks `evaluatePasskeyGrant(...).valid`
before calling `POST /actions/jobs/{id}/rerun`. In production those helpers are
imported from `/opt/agent-tools/bin/grant-valid.mjs`; if an inline-script test
harness does not inject `loadCredential` / `evaluatePasskeyGrant` (e.g.
`test/recheck-concurrency.test.js`), the pre-check is skipped safely and the
script reruns matching failed/cancelled jobs as before. If `MAX_COMMENT_PAGES`
is not injected alongside the helpers, it falls back to `20`.

## Contents

- `agent-tools-workflows.patch` — unified diff against `.github/workflows/self-gate.yml`
  and `.github/workflows/grant-valid.yml`.
- `README.md` — this apply, rollback, cost, and acceptance guide.

## Apply (Admin on `main`)

```sh
git apply --check patches/grant-waiting-poll/agent-tools-workflows.patch
git apply patches/grant-waiting-poll/agent-tools-workflows.patch
npm test
actionlint .github/workflows/self-gate.yml .github/workflows/grant-valid.yml
git add .github/workflows/self-gate.yml .github/workflows/grant-valid.yml
git commit -m "admin: apply grant waiting poll workflow patch (JAM-415)"
```

## Rollback

Revert the admin commit:

```sh
git revert <admin-commit-sha>
```

Or reverse-apply the patch directly:

```sh
git apply -R patches/grant-waiting-poll/agent-tools-workflows.patch
```

No ruleset, `image.lock`, or `bin/` changes need to be reverted.

## Cost & Rate-Limit Summary

With `loadCredential` cached once per job, each waiting PR makes ~2 GET requests
per 30 s tick (`240 req/hr/PR`).

| Profile | Interval | Internal Cap | Worst-Case Runner Min / PR | API Req / Hr / PR | Concurrent Waiting PRs (1,000 req/hr limit) |
|---|---|---|---|---|---|
| **Baseline (JAM-415)** | **30 s** | **355 min (~6 h)** | **355 min** (`timeout-minutes: 360`) | **240 req/hr** | **~3–4 PRs** (leaving ~150 req/hr headroom) |
| Lower-API option | 60 s | 355 min (~6 h) | 355 min | 120 req/hr | ~7–8 PRs |
| Balanced option | 60 s | 120 min (2 h) | 120 min | 120 req/hr | ~7–8 PRs |

- Public repo `ubuntu-latest` minutes are $0 (subject to the 20-job Free / 60-job Pro concurrency cap and `1,000` req/hr `GITHUB_TOKEN` rate limit).
- Private repo cost (if ever applicable) at `$0.008/min` is `$2.84` per worst-case 355-minute ungranted PR.
- Gating `grant-valid.yml` reruns on `evaluatePasskeyGrant(...).valid` caps ungranted PRs at a single 6 h poll cycle; posting a valid grant restarts the job immediately.

## Throwaway-PR Acceptance

1. Open a throwaway PR targeting `main` without posting a grant.
   - Verify `sdlc / grant-valid` shows yellow **`in_progress`** and PR `mergeStateStatus` is `BLOCKED`.
2. Post a valid current-head passkey grant comment.
   - Verify `sdlc / grant-valid` flips to **`success`** within ~30 s (no manual rerun) and PR `mergeStateStatus` becomes **`CLEAN`**.
3. Push a trivial commit to the same throwaway PR.
   - Verify the previous head's polling job is cancelled and the new head's `sdlc / grant-valid` starts as yellow `in_progress` and `BLOCKED`.
4. Close the throwaway PR without merging.
