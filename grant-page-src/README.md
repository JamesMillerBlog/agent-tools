# grant-page-src

Static passkey grant page (S3.3). **Not published from agent-tools.** Patricia copies these files into the root of
James's org Pages repo (`<org>.github.io`). No build step, no dependencies, no third-party code or assets.

Files: `index.html` + `grant.js` (approve), `register.html` + `register.js` (create the passkey),
`challenge.js` (vendored, see below), `config.js`, `style.css`.

## Deploy / copy steps

1. Edit `config.js` in the copy: `origin` (for example `https://<org>.github.io`), `rpId` (its hostname),
   `credentialId` (from registration, or `null` to let the passkey be discovered), `allowedRepos`.
   `apiBase` must stay `https://api.github.com` (it is the only host the CSP allows). `relayUrl` is
   `https://grant.jamesmiller.blog`; that one exact host is also in `connect-src` of `index.html` (`register.html`
   keeps `https://api.github.com` only), nothing else.
   Config is a JS module (`export default {...}`), not JSON: a JSON module import is checked against `connect-src`
   and would be blocked by the CSP.
2. Copy the whole directory (all files, flat) to the root of the Pages repo. Enable Pages from branch `/`.
3. Open `https://<org>.github.io/register.html` on the phone, tap Create passkey (NordPass), copy the JSON, send it to
   Patricia. It becomes `rules/grant-credential.json` in each repo, then `credentialId` goes into `config.js`.
4. Grant link: `https://<org>.github.io/?pr=JamesMillerBlog/blog%23143&pr=JamesMillerBlog/agent-tools%2345`
   (1 to 10 `pr` values, `repo#number`, `#` encoded as `%23`). No sha in the link; the page reads the current head.

With the placeholder config (`example.invalid`) the page refuses to sign and says it is not configured.
It also refuses when `location.origin` differs from `config.origin`.

## Local request mode (S3.4)

`?entries=<repo>%23<pr>@<fullsha>,...&exp=<ISO Z>&return=http://127.0.0.1:<port>/r/<nonce>` (made by
`bin/grant-request.mjs`, see `docs/grant-flow.md`). The page lists every entry and the exp before the Approve tap and
signs exactly that. Any refusal or head mismatch blocks the whole batch. `exp` must be in the future and at most 24 h
away. `return` is honoured only if it matches `^http://127\.0\.0\.1:<port>/r/<43 chars>$` (strict, no URL
normalisation); then, after signing, the page navigates to it with the grant line in the fragment. Otherwise it shows
the grant line with Copy. CSP is unchanged. The legacy `?pr=` mode still works.

## rpId and origin

A passkey is bound to the rpId and origin it was created under. Moving the page to another origin or rpId means
**registering a new passkey** and replacing `rules/grant-credential.json` in every repo (and `credentialId` in
`config.js`). Never host this page on a shared origin such as `<user>.github.io`.

## Behaviour

- Shows title, repo, number, full head sha, checks and state for each PR (all strings via `textContent`).
  Closed, merged, draft and unsupported-repo PRs are shown as refused and left out of the batch.
- One tap signs ONE challenge over all displayed entries (canonical order) with `userVerification: required`.
  Right before signing the heads are fetched again; any change aborts with nothing signed and the list refreshes.
- `exp` is now + 23 h (the verifier caps at 24 h; the 1 h margin absorbs clock skew). It is shown on the page.
- Output is the `sdlc-grant-v2 ...` line in a read-only box with Copy. After signing the page POSTs `{line}` as
  JSON to `relayUrl + "/grant"` and shows a tick per PR from the relay's results; on refusal or network failure the
  line stays in the box for Copy. `window.GRANT_SUBMIT` stays unset; if defined, the page still calls it.
- Network hosts: `api.github.com` and the relay (`index.html` only). Meta CSP of `index.html`: `default-src 'none';
  script-src 'self'; style-src 'self'; connect-src https://api.github.com https://grant.jamesmiller.blog; base-uri 'none'; form-action 'none'`. A meta CSP cannot set
  `frame-ancestors`; the host cannot add headers on GitHub Pages.

## Vendored challenge function

`challenge.js` is a byte-identical copy of `src/lib/grant-challenge.js` (browser-safe, WebCrypto). Update both
together: `cp src/lib/grant-challenge.js grant-page-src/challenge.js`. `test/grant-page.test.js` fails if the bytes
differ and fuzzes that it produces the same challenge as `buildChallenge` in `src/lib/grant.js`.

## Tests

`npx vitest run test/grant-page.test.js` uses a small DOM fake and the software authenticator, and runs
`bin/grant-verify.mjs` on the produced line. No browser or virtual authenticator is used.

## Manual first-device checklist (real passkey, run once after hosting)

1. Open `register.html` on the phone; create the passkey in NordPass; JSON has `credentialId`, ES256 `publicKeyJwk`,
   the right `rpId` and `origin`. Send it to Patricia.
2. Open a grant link for a throwaway open PR. Title, repo, number, full sha and checks match GitHub.
3. Tap Approve; NordPass asks for user verification; a grant line appears. Copy works.
4. `bin/grant-verify.mjs rules/grant-credential.json <line> --repo R --pr N --head <sha>` exits 0.
5. Push a commit to the PR, tap Approve on the stale page: it aborts with "Nothing was signed".
6. Open a link with a closed PR and a PR from another repo: both shown as refused, no button if nothing is left.
7. Layout at 390x844 has no horizontal scroll.
