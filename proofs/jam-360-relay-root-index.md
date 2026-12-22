# Proof: JAM-360 — Serve `/index.html` at `/` on private grant page

## Decision and locked paths

- **Fix chosen:** Option (a) in `relay/private-page.mjs` (called by `relay/worker.js` default `fetch`).
- For `GET` and `HEAD` requests on exactly `url.pathname === "/"`, fetch `/index.html` (preserving `url.search`, `request.method`, and `request.headers`) from `env.ASSETS`.
- Returns `200` directly (no `302` redirect), with the exact same body and security headers (`Content-Security-Policy`, `X-Content-Type-Options`, `Referrer-Policy`, `Cache-Control`, `Content-Type`) as `/index.html`.
- Non-`GET`/`HEAD` requests on `/` return `405` with CSP. Other paths are unchanged (`404` stays `404`, `/index.html` and `/register.html` stay `200`).
- **Locked paths:** None of the modified files (`relay/private-page.mjs`, `relay/private-page.acceptance.mjs`, `test/contract-flow.test.js`) match `.sdlc/protected-paths`. `relay/wrangler.toml` is not locked and was not modified. No admin patch is required.
- **Link builders & docs:** `src/commands/prework.js` already emits `https://grant.jamesmiller.blog/?kind=contract#<payload>`. No doc or README instructs opening `/index.html` on `grant.jamesmiller.blog`.

## Failing-first run (before fix)

Command: `node --test relay/private-page.acceptance.mjs`
Exit code: `1`

```
pass 6
fail 2
AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:
404 !== 200
  at Worker serves both pages and CSP on assets, API, refusal, preflight, missing files and exceptions
AssertionError [ERR_ASSERTION]: /
404 !== 200
  at root path serves /index.html with identical headers/body, query preserved, HEAD works, non-GET/HEAD 405, docs clean
```

## Passing run (after fix)

Command: `node --test relay/private-page.acceptance.mjs && npx vitest run --maxWorkers=2`
Exit code: `0`

```
node --test relay/private-page.acceptance.mjs:
  tests 8
  pass 8
  fail 0
  skipped 0

vitest run --maxWorkers=2:
  Test Files  97 passed (97)
       Tests  2097 passed | 73 expected fail | 6 skipped (2176)
```

## Note on deployment

No Cloudflare calls or deployments were performed. The live Worker requires a human deploy (`node relay/deploy-private.mjs`) before `https://grant.jamesmiller.blog/` returns `200` in production.
