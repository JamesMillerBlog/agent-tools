# Gate dependencies (`sdlc:requires`)

A PR can be held until a named dependency is met. Declare it in the PR body, one marker per
dependency (repeatable; several names in one marker also work):

```
<!-- sdlc:requires containment-proof -->
```

The gate (`sdlc ci gate`, the `sdlc / gate` check) adds a `requires` check. No markers: `skip`.
Each declared dependency becomes a `requires:<name>` check that **fails** while unmet, with a
message naming the dependency and what satisfies it. An unknown or empty name fails closed.

## Registry (`src/lib/requires.js`)

| Name | Met when |
| --- | --- |
| `containment-proof` | `proofs/containment.json` on the default branch of `JamesMillerBlog/agent-tools` is valid, all four layers are `pass`, and its `image_digest` equals the digest in the **current** `image.lock` on that branch |

## Containment proof schema

```json
{
  "schema": 1,
  "image_digest": "sha256:<64 hex>",
  "test_commit": "<commit SHA that holds the test evidence>",
  "date": "2026-12-19",
  "layers": {
    "launch":         { "status": "pass", "evidence": "optional string, max 2000 chars" },
    "credentials":    { "status": "pass" },
    "merge_backstop": { "status": "pass" },
    "detection":      { "status": "pass" }
  }
}
```

Strict: unknown keys or layers, a missing layer, a status other than `pass`/`fail`, or a bad digest
or date make the proof invalid. Bumping `image.lock` makes an existing proof stale (digest mismatch)
until it is re-run against the new image.

## Verifier

```
sdlc proof verify containment [--json]
```

Exit 0 when met, 1 when not met (`data.problems` lists why), 2 on usage. `--json` prints the
standard envelope; `data` has `met`, `problems`, `image_digest`, `lock_digest`, `layers`.

## How the gate fetches it (no new secrets)

`agent-tools` is public, so the gate reads `raw.githubusercontent.com/JamesMillerBlog/agent-tools/HEAD/...`
(`HEAD` = default branch) with no token. Fixed origin, redirects refused, 64 KiB cap, 15 s timeout,
any fetch error fails closed. raw.githubusercontent caches for about 5 minutes. If agent-tools ever
goes private this needs a read token passed to the gate.

## Re-running the gate when the proof lands

The gate runs on `pull_request`; a PR does not re-trigger when agent-tools main changes. Trigger:
`.github/workflows/requires-recheck.yml` (reusable; admin-only, copy from `patches/cp5/requires-recheck.yml.txt`). Run it from a schedule in the repo that owns the PR,
because only that repo's token can re-run its own workflow runs. It checks out agent-tools main, runs
`sdlc proof verify containment`, and only when that passes re-runs (`gh run rerun --failed`) the latest
failed `sdlc` run of each open PR whose body contains `sdlc:requires`. Idempotent; after the re-run
passes it is not touched again. Latency is the cron interval. Caller:

```yaml
name: 'sdlc requires recheck'
on:
  schedule: [{ cron: '*/15 * * * *' }]
  workflow_dispatch:
permissions: { contents: read, actions: write, pull-requests: read }
jobs:
  recheck:
    uses: JamesMillerBlog/agent-tools/.github/workflows/requires-recheck.yml@<ref>
```

agent-tools itself uses `self-requires-recheck.yml` (from `patches/cp5/self-requires-recheck.yml.txt`) (also fires on push to main touching the proof
or `image.lock`). Adding a new registry dependency needs its own met-check wired into the recheck job.

## Rollout requirement

The gate runs the `sdlc` baked into the pinned image in `gate.yml`. This feature only takes effect
for consumer PRs after the image is rebuilt from this code and the digest is bumped in `image.lock`
and `gate.yml` (item 38), then the blog callers point at that `agent-tools` ref and add the recheck
caller above. The proof itself is written by a human or Patricia after the containment tests pass;
nothing here creates it.
