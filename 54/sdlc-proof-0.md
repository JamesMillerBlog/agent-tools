# Proof: relay go-live fixes (JAM-358), rebased on main c89952c

- full suite `npx vitest run`: exit 0; Tests  874 passed | 1 skipped (875)
- relay + page + grant-flow tests (WRANGLER_JS set so the dry-run test runs): exit 0; Tests  139 passed (139)
    - test/relay.test.js: 29 passed, 0 failed, 0 skipped
    - test/relay-golive.test.js: 9 passed, 0 failed, 0 skipped
    - test/grant-page.test.js: 30 passed, 0 failed, 0 skipped
    - test/grant-page-relay.test.js: 12 passed, 0 failed, 0 skipped
    - test/grant-flow.test.js: 59 passed, 0 failed, 0 skipped
- dry run, no Cloudflare login, metrics off: `wrangler deploy --config relay/wrangler.toml --dry-run --outdir /tmp/wr-out` from repo root: exit 0; outdir: README.md worker.js worker.js.map 
- `sh -n relay/deploy.sh`: exit 0
