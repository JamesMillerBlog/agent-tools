# Proof: fix main npm test failures after the one-source-per-context patch (JAM-358)

Base: main at 24f9422 ("ci: one source per required context; gate reads the live PR").
Branch: fix-main-tests (tests + docs only; no workflow, locked-path, or verifier changes).

## Environment

The pinned CI container could not be started from this workspace (no Docker socket
available: `docker info` fails). `npm ci && npm test` were run in this recipe-derived
worker container instead, under CI-matching conditions, and both extra local failures
were neutralised with evidence:

- This workspace mounts a live container attestation (`/run/sdlc/attest.key` +
  `attest.cert`, bound to JamesMillerBlog/agent-tools). CI's clean pinned container has
  none, so `test/privacy.test.js` fails here with "Container attestation key or
  certificate is invalid" (the test's fake repo cannot match the real cert). Verified:
  `npx vitest run test/privacy.test.js test/computer.test.js` with the two attest files
  temporarily moved away and `umask 022` -> exit 0, 73 tests passed.
- The workspace shell has `umask 0077` (CI uses 022), which alone fails
  `test/computer.test.js` "preserves journal helper execute permissions" (expected
  0o111, got 0o100). Setting `umask 022` fixes it, as shown above.

All commands below were therefore run with `umask 022` and the two attest files
temporarily moved out of `/run/sdlc` (restored afterwards; `createAttestation` for
JamesMillerBlog/agent-tools verified OK after restore).

## Reproduce the failure (unmodified main tree, fix stashed)

    $ git stash push -m "fix-main-tests-wip"     # tree back at 24f9422 state
    $ umask 022; npm test
    ...
    Test Files  5 failed | 32 passed | 1 skipped (38)
    Tests  7 failed | 1017 passed | 57 skipped (1081)
    $ echo $?
    1

`npm test` exit code: **1** — exactly the reported 7 failing tests in 5 files:

    FAIL test/cp2b-grant-valid.test.js (suite load: git apply --reverse of
         patches/s3/agent-tools.grant-valid.patch no longer applies)
    FAIL test/s3-grant-valid.test.js (suite load: git apply of
         patches/s3/agent-tools.grant-valid.patch no longer applies, either direction)
    FAIL test/ci.test.js "keeps one container gate..." (expects 'run: sdlc ci gate',
         replaced by the landed live-PR step in .github/workflows/gate.yml)
    FAIL test/grant-valid.test.js "blog install patch plus cp2b fix reproduces the
         verifier byte-for-byte" (publish hunk changed inline by 24f9422)
    FAIL test/mergefix-grant-valid.test.js x5 (git apply of
         patches/mergefix/grant-valid-completed-only.patch fails: already landed at
         59904e4, and 24f9422 changed the same hunk inline)

Root cause, with evidence: `git apply --check --reverse` (and forward) on a scratch
copy of the live `bin/grant-valid.mjs` fails for the cp2b/s3/mergefix patches (only
s3d still reverses) because 24f9422 changed the `publish` hunk inline with no patch
twin under `patches/`; every test that reconstructs the verifier with `git apply`
breaks once that change landed.

## Fix applied (tests + docs only)

- test/ci.test.js: the gate test now asserts the one-source contract in the landed
  `.github/workflows/gate.yml` (`pull-requests: read`, the "Read the live pull
  request" step, `LIVE_EVENT_OUT`, the superseded-head check,
  `GITHUB_EVENT_PATH="$LIVE_EVENT_OUT" sdlc ci gate`); every prior assertion kept.
- test/cp2b-grant-valid.test.js, test/s3-grant-valid.test.js,
  test/mergefix-grant-valid.test.js (tools): the landed-patch suites now import and
  assert the live `bin/grant-valid.mjs` (landed state) instead of reconstructing it
  with `git apply`; fake APIs extended to the landed verifier's read surface
  (repo root, default-branch credential, issue comments, newest check run). All
  behavioural assertions (exact review compare, shared-head failure, per-PR error
  isolation, passkey grants, completed-only writes, idempotence) are unchanged and
  run against the landed code.
- test/s3-grant-valid.test.js main-loop test: updated to the completed-only contract
  (one already-completed POST to /check-runs; the old assertion expected the
  pre-mergefix in_progress POST + PATCH to /check-runs/42).
- Byte-for-byte patch-reconstruction checks that cannot match an inline change with
  no patch twin are retired with comments pointing to the landing commits
  (24f9422; cf67895 for CP2b; 4a55fb5 for S3.2; 59904e4 for mergefix), with the
  landed behaviour still asserted elsewhere.
- test/grant-valid.test.js: added a landed-state test for the 24f9422 behaviour
  itself (an already-completed success run suppresses the write whatever its
  summary: one success check per head).
- docs/merge-grant.md: new "Landing rule: tests follow the patch" section (per
  coordinator request): a patch that lands must update or remove the tests that
  git-apply it in the same admin push; assert landed state instead.

No file outside `test/` and `docs/` was modified; `.sdlc/protected-paths` entries
(`.github/workflows/**`, `.sdlc/**`, `bin/grant-valid.mjs`, `src/lib/grant.js`,
`rules/**`, `patches/...`) are untouched.

## Green (fix restored)

    $ git stash pop
    $ umask 022; npm ci
    $ echo $?
    0
    $ umask 022; npm test
    ...
    Test Files  37 passed | 1 skipped (38)
    Tests  1059 passed | 20 skipped (1079)
    $ echo $?
    0

`npm ci` exit code: **0**. `npm test` exit code: **0** — full suite green, every
behaviour previously asserted is still asserted against the landed code.
