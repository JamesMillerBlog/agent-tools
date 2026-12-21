# JAM-363 opaque mounted-credential correction

The first implementation incorrectly inferred App credentials from a `ghs_`
prefix. The live recipe uses an opaque mounted credential that the existing
`readToken` path already handles for attestation and CodeRabbit posting.

Correction: `readAppToken` still reads only `/run/sdlc/token` through
`readToken({}, read)`, preserving non-empty/whitespace validation and disabling
human environment-login fallback. It no longer guesses a token prefix. The
recipe provisioner remains responsible for supplying the App credential. The
repository allowlist, PR membership, fixed GitHub API origin, and reply App
attribution remain unchanged. No new credential probe endpoint was introduced.
No live credential was inspected, printed, copied, or stored.

## Red then green

- Added three acceptance cases using an explicitly synthetic, opaque,
  non-`ghs_` fixture, covering threads, replies, and resolution against stubbed
  GitHub only. `npx vitest run test/pr-threads.test.js` exited **1** before the
  production correction: three failed, 51 passed.
- After removing the prefix guard:
  `npx vitest run test/pr-threads.test.js test/pr.test.js test/coderabbit-tag.test.js`,
  **exit 0**, 159 tests passed across three files.
- Replaced token-prefix rejection assumptions with empty/whitespace-content
  validation tests. Missing mounted token still refuses environment fallback;
  request-boundary assertions verify the mounted synthetic credential is used.
- Full worktree `npm test` exited **1**: 1697 passed, one failed, 73 expected
  failures and two skipped; seven Node acceptance tests passed. The failure is
  an existing source-literal assertion in `refresh-watch.test.js`: pre-existing
  worktree formatting changed single quotes around `/run/sdlc/token` to double
  quotes. Those formatting edits are not included in the staged correction.
  This failure is retained rather than weakening that test.
- An exact-staged-source archive run under Node.js 22.19.0/gitleaks 8.30.1
  exited **1**: 1669 passed, ten failed, 73 expected failures and 21 skipped.
  Eight failures were five-second timeouts in existing CI/privacy/proof tests;
  two proof-activation tests needed Git history absent from the source archive.
  This is not passing full-suite evidence; no tests or timeouts were weakened.
- Coordinator then authorized stashing only the unrelated formatting, preserving
  the staged fix, and treating clean-checkout GitHub CI as full-suite authority.
  `npx vitest run test/pr-threads.test.js test/pr.test.js test/coderabbit-tag.test.js test/refresh-watch.test.js`
  in the checkout with Git history exited **0**, all 164 tests passed across
  four files. `node --check src/lib/github.js` and `git diff --cached --check`
  also exited **0**.

## Publication and live boundaries

Coordinator authorized one new source push to replace head `207d63b`, restarting
its grant request. Source publication uses `push-from-container.sh` as App.
After that push, the worker re-attests and invokes read-only
`sdlc pr threads 95 --json` exactly once. The result, IDs and resolved flags
are reported separately and appended to PR96 body if successful. No live
`reply` or `resolve` is permitted, and no merge is performed.

Pre-existing worktree-only formatting edits are excluded from this correction
commit. They were preserved in a named `git stash push --keep-index` entry,
`JAM-363 unrelated formatter edits`, leaving the staged correction intact.
The correction does not include or modify unrelated tests.
