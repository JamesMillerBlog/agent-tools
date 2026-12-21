# Private grant page proof (JAM-360, commit f2cd809)

Red then green:
- Acceptance tests written first, before implementation: `node --test relay/private-page.acceptance.mjs` exit 1 (missing build script, Access config, admin patch). Log /tmp/privatepage-red.log.
- Review fix after green: first implementation reformatted relay/worker.js and replaced wrangler.toml CREDENTIAL_JSON with a placeholder, which broke 2 existing tests in test/relay.test.js (`npx vitest run` exit 1, failures: "imports src/lib/grant.js rather than copying verification logic", "wrangler.toml CREDENTIAL_JSON equals rules/grant-credential.json"). Fixed by restoring worker.js (2-line hook) and the registered credential in wrangler.toml; existing tests unchanged.

Final runs on the committed tree:
- `node --test relay/private-page.acceptance.mjs`: exit 0 (7 tests: assets+CSP on every response, same origin/no CORS/no external hosts, config origin/rpId, GitHub read proxy bounds, Access config, admin patch scope, deploy bootstrap/no-op). Log /tmp/privatepage-final-acceptance.log.
- `npx vitest run` (entire existing suite, tests unchanged): exit 0, 39 files, 1088 passed, 1 skipped. Log /tmp/privatepage-all-tests.log.
- `node relay/build-assets.mjs`: exit 0.
- Offline Access render with fixture UUID/email, no API call: exit 0 (earlier run, /tmp/privatepage-access-rendered.json).
- Recipe container Node 22.19.0 acceptance run: exit 0 (earlier run, /tmp/privatepage-node22.log).

Not run / not proven:
- `wrangler deploy --dry-run`: exit 1 earlier without credentials (/tmp/privatepage-wrangler.log). No deploy, no wrangler login, no Cloudflare or GitHub account action performed.
- Real Access enforcement, passkey registration at the new origin, and the admin patch landing are human/admin steps and unproven.
