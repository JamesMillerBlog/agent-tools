# queue-bypass patch (JAM-358)

`blog.queue-bypass.patch` re-applies blog PR 139's Mergify queue bypass on top of the
landed one-source `sdlc.yml` (blog main `e235413`). It touches two blog files:

- `.github/workflows/sdlc.yml`: new `queue-bypass` job, and the `sdlc` gate `if` now also skips Mergify batch PRs.
- `scripts/release/sdlc-workflow.test.mjs` (new): guards the queue clauses and the exact-complement property (`node --test`).

## Why

1. Mergify opens a draft `mergify/merge-queue/*` PR per batch; the real gate fails it (no ticket or PR marker), so the queue stalls.
2. `sdlc / gate` is required; a skipped caller job reports nothing, so `queue-bypass` takes that exact name only under the queue clauses.
3. Clauses: same-repo head, `mergify/merge-queue/` prefix, author `mergify[bot]`, `draft == true` (branch name alone is spoofable).
4. `sdlc`, `release-bypass`, `queue-bypass` conditions are exact complements: exactly one producer of `sdlc / gate` per PR.
5. Every PR in a batch already passed the real gate to be queued; the bypass never runs for forks or non-draft PRs.

## Apply (repo admin; workflow files are protected paths)

```sh
git clone https://github.com/JamesMillerBlog/blog && cd blog
git checkout -b ci/queue-bypass origin/main        # main must be e235413 or the same sdlc.yml
git apply --check /path/to/agent-tools/patches/queue-bypass/blog.queue-bypass.patch
git apply /path/to/agent-tools/patches/queue-bypass/blog.queue-bypass.patch
node --test scripts/release/sdlc-workflow.test.mjs
git add -A && git commit -m 'ci(sdlc): bypass sdlc / gate only for Mergify batch draft PRs (JAM-358)'
```

Then push and open the PR as an admin. Agent-tools test: `npx vitest run test/queue-bypass-patch.test.js`.
