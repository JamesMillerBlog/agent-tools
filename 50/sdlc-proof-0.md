# S3.7 relay proof (JAM-358, item 63)

Worker that turns the passkey grant page's approval into PR comments through the
`sdlc-grant-relay` GitHub App on James's existing Cloudflare account. Code + tests + docs only:
no Cloudflare call, no deploy, no GitHub App creation, no credential minted or read.

## Delivered

- `relay/worker.js` — module Worker, no runtime dependencies. Imports verification from
  `src/lib/grant.js` (no copied logic; test enforces the import and absence of reimplemented
  crypto). POST /grant: method/content-type/16 KB/origin checks, per-IP + global in-memory rate
  limit (5/min, 30/min, documented per-isolate limitation in docs), passkey verification against
  the registered public key (exp <= 24 h, 1-10 entries, repos allowlisted), per-entry public-API
  check that each PR is open at the CURRENT signed head, all-or-nothing before posting, RS256 App
  JWT via WebCrypto (PKCS#8 PEM -> JWK parsed in-file), short-lived installation token per
  request, fixed-template comment (never user-supplied text beyond the verified line), idempotent
  skip when an identical comment exists, per-entry results, CORS only for
  `https://james-miller-blog.github.io`, no token/key/grant-line in logs or responses.
- `relay/wrangler.toml` — vars only (allowed origin, credential public JSON, app id, installation
  ids); `RELAY_APP_PRIVATE_KEY` documented as secret-store only. Test enforces CREDENTIAL_JSON
  equals `rules/grant-credential.json`.
- `relay/deploy.sh` — local deploy; Cloudflare token from macOS Keychain (service
  `sdlc-grant-relay-cloudflare`), App key piped from a user-named file, never printed; refuses
  placeholder config. No CI deploy workflow added (docs explain why CI deploy is NOT
  recommended).
- `docs/relay-setup.md` — exact James clicks (a)-(e): GitHub App creation (Issues write only;
  the PR-comment permission claim stated with its falsifiable test), Cloudflare token scopes +
  exact `security add-generic-password` command, deploy, hand relay URL to Patricia, throwaway-PR
  test; "grant request end to end" section tying to S3.4 (receiver stays as offline fallback);
  "everything only James can do" list; rate-limit and CI-deploy notes.
- `patches/s3c/page-relay.patch` — page integration only: `relayUrl` in grant-page-src/config.js
  and `connect-src https://api.github.com <relay host>` in index.html. Will be REBASED after
  item 61's (S3.4) page PR merges — say so on the PR. `grant-page-src/` itself untouched.
- `test/relay.test.js` — 29 tests, mocked fetch, S3.1 software authenticator, throwaway RSA key.
- `test/s3-grant-valid.test.js` — one-line fix of a pre-existing time bomb (see below).

## Acceptance steps, real exit codes

```
$ npx vitest run test/relay.test.js          # relay tests
      Tests  29 passed (29)
exit 0

$ git apply --check patches/s3c/page-relay.patch   # against clean grant-page-src (main state)
exit 0

$ npm test                                    # full suite
      Test Files  21 passed (21)
      Tests  684 passed (684)
exit 0

$ sh -n relay/deploy.sh                       # deploy script syntax
exit 0
```

Repo suite runs under vitest (`npm test`), not `node --test`; relay tests are written as vitest
to run inside the existing CI suite.

## Relay test coverage (each spec rejection proven)

wrong origin (403, no CORS), OPTIONS only for allowed origin, non-POST (405), off-path (404),
oversize body (413), wrong content type (415), bad signature / other credential id / expired /
exp > 24 h / 11 entries / duplicate entries / repo outside allowlist (422, zero GitHub calls),
stale head and closed PR on one of two entries -> NO comment posted anywhere and no token minted
(422 entry_refused per-entry), unknown PR (pr_not_found), fixed template only (extra user fields
ignored; posted body is exactly RELAY_NOTE + verified line), replay idempotent (skipped, one POST),
comment POST failure per-entry (502), per-IP rate limit (429 after 5/min; other IP unaffected),
error bodies + logs contain no key, token or grant line (sentinel installation token and
sentinel PEM fragment asserted absent from every response, every log line and every outgoing
Authorization header), App JWT RS256 verifies against the throwaway public key (iss, short
expiry), PKCS#8 PEM parser accepts a real generated key and rejects garbage.

## Pre-existing failure found and fixed (test-only)

`npm test` on clean HEAD (my files absent) failed 1/684:
`test/s3-grant-valid.test.js > main refresh loop: one failing PR does not stop the others`.
Cause: `main()` in `bin/grant-valid.mjs` validates with the real clock; the test's grant expires
at 2026-12-20T13:00Z and the machine clock had passed 13:00Z — a time bomb, unrelated to S3.7.
Fix: pin `Date.now` to the test's NOW around the `main()` call and restore it in `finally`.
Same one-line scope, no assertion weakened; full suite 684/684 after the fix.

## Constraints honored

- Protected paths untouched: `.sdlc/**`, `rules/**`, `src/lib/grant.js`, `bin/grant-valid.mjs`,
  `bin/grant-verify.mjs` unmodified; no `.github/workflows/**` edits.
- `grant-page-src/` and `bin/grant-request*` untouched (page integration is patch-only;
  S3.4/item 61 parallel work not disturbed).
- No secret committed anywhere; all test keys generated at runtime; gitleaks-clean repo state.
- No Cloudflare calls, no deploy, no GitHub App creation, no credentials minted or read.
- Proof uses relative paths; no private terms.

## Local machine note (not repo state)

A git stash entry `temp-relay-page` (the two page edits, byte-identical to
`patches/s3c/page-relay.patch`) was left on this Mac because the safety guard blocked
`git stash drop`. Safe to drop: `git stash drop stash@{0}`.
