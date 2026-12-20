# S3.3 proof (grant-page-src)

NOTE: this branch contains PR 45 commits (S3.1 + S3.1b) until PR 45 merges. Merge 45 first, then rebase this.

Spec deviation approved by Keith: config is `config.js` (JS module), CSP unchanged. A JSON module import is blocked by `connect-src https://api.github.com`.

| command | exit |
|---|---|
| `npx vitest run` (full suite):       Tests  628 passed (628) | 0 |
| `npx vitest run test/grant-page.test.js`:       Tests  30 passed (30) | 0 |
| `bin/grant-verify.mjs` on a software-authenticator grant (the page-produced line is verified for each entry inside test AC6, same binary) | 0 |
| `cmp src/lib/grant-challenge.js grant-page-src/challenge.js` (byte-identical) | 0 |

Browser check (headless Chrome, real unmodified CSP, localhost copy with placeholder-free config, no pr param): page script ran, status "No pull requests given...". Before the config.js change the same check stayed on "Loading..." (blocked).

Screenshot `docs/artifacts/s3-3/grant-390x844-mock-api.png`: NOT a production-config render. It used a local mock API, a widened connect-src in a temp copy, and a 390px iframe (headless Chrome has a minimum window width). No virtual authenticator available: manual first-device checklist is in grant-page-src/README.md.
