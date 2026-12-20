# Proof: relay go-live fixes (JAM-358)

- full suite `npx vitest run`: exit 0; Tests  752 passed | 1 skipped (753)
- relay + page tests (WRANGLER_JS set so the dry-run test runs): exit 0; Tests  78 passed (78)
    - test/relay.test.js: 28 passed, 0 failed, 0 skipped
    - test/relay-golive.test.js: 9 passed, 0 failed, 0 skipped
    - test/grant-page.test.js: 30 passed, 0 failed, 0 skipped
    - test/grant-page-relay.test.js: 11 passed, 0 failed, 0 skipped
- dry run, no Cloudflare login, metrics off: `wrangler deploy --config relay/wrangler.toml --dry-run --outdir /tmp/wr-out` from repo root: exit 0; outdir: README.md worker.js worker.js.map 
- `sh -n relay/deploy.sh`: exit 0
