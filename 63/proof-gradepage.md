# JAM-360 grant page redesign proof

Scope: grant-page-src/index.html, register.html, style.css, grant.js (check badge classes only), and test/grant-page-presentation.test.js. Blog reference read-only: web/src/app/globals.css (Byte Mark teal/rose, tonal surfaces, rounded cards, spacing and typography hierarchy). System font substitutes; no blog content or external assets copied.

Commands below record actual process exit codes. Expected RED acceptance failure is intentional, not a passing check. No host GitHub credentials used; publication only through `sdlc pr open` in the App recipe container. No deployment or merge performed.

- Container setup: `docker run ... a3b02e689dc8` / archive transfer / `npm ci --ignore-scripts`: exit 0.

- BEFORE: `docker exec grant-page-jam360 npm test -- test/grant-page.test.js test/grant-page-relay.test.js test/grant-flow.test.js`: exit 0.

- RED (before implementation): `docker exec grant-page-jam360 npm test -- test/grant-page-presentation.test.js`: exit 1; expected failure: explicit light/dark schemes absent. Six tests total, five pass, one fails.

- GREEN: `docker exec grant-page-jam360 npm test -- test/grant-page-presentation.test.js test/grant-page.test.js test/grant-page-relay.test.js test/grant-flow.test.js`: exit 0.

- Expanded GREEN (contrast + check badges): `docker exec grant-page-jam360 npm test -- test/grant-page-presentation.test.js test/grant-page.test.js test/grant-page-relay.test.js test/grant-flow.test.js`: exit 0.

- Browser capability probe: `docker exec grant-page-jam360 sh -c "command -v chromium/chromium-browser/google-chrome/firefox/playwright"` (explicit successful capability report): exit 0. No headless browser available in container; 390px light/dark screenshots not produced.

- `git diff --check`: exit 0.

- `git branch -m JamesMillerBlog/JAM-360-grant-page-style`: exit 0.

- Publication template prerequisite: `test -f .github/pull_request_template.md`: exit 0.

- Protected-path diff check: `git diff --name-only -- .github/workflows .sdlc rules bin/grant-valid.mjs src/lib/grant.js bin/grant-verify.mjs`: exit 0; no paths reported.

- No-mount test container: `docker inspect grant-page-jam360 --format {{json .Mounts}}`: exit 0; result []. Image a3b02e689dc8, Node v22.19.0.

- Full container suite: `docker exec grant-page-jam360 npm test`: exit 0. Full output: /tmp/grant-page-full.log.

- App recipe provisioning: `ORCA_VM_INSTANCE_ID=jam360-grant-style SDLC_REPO=JamesMillerBlog/agent-tools node bin/sdlc recipe create mac-docker`: exit 0.

## Results and boundaries

- Existing unchanged baseline: 3 files, 101 tests passed (exit 0).
- New acceptance RED: 5 passed, 1 expected failure (exit 1) before page/CSS implementation.
- Final focused suite: 4 files, 109 tests passed (exit 0), including 8 presentation tests.
- Full suite: 38 files passed, 1 skipped; 1069 tests passed, 20 skipped (exit 0).
- WCAG AA foreground/background token pairs checked for both themes, minimum 4.5:1. Focus rings, 48px minimum buttons, 16px textarea text, wrapping hashes, no external font loads. Status space reserved; system fonts avoid font-load shift. Dynamic request/output expansion remains intentional.
- Source contracts: exact pre-change CSP strings, no inline code/style/handlers, local asset URLs only, original IDs/control roles and query names retained. Existing WebAuthn/request/register/relay tests unchanged.
- Primary LSP tool: 4 files clean, 1 timeout; no build/typecheck claim from timeout. Lens reported pre-existing unchecked new URL(cfg.origin) in grant.js load(); left unchanged because approval/error behaviour must not change. Existing ternary/style !important warnings also predate redesign; [hidden] safety rule intentionally retained.
- No headless browser executable found in container (chromium, chromium-browser, google-chrome, firefox, playwright); no screenshot or rendered-mobile claim. Real-device passkey and 390px visual checks remain manual.
- No protected paths modified; register.js, challenge.js, config.js unchanged. grant.js change only assigns check-pass/check-error CSS classes; failed checks still have identical approval eligibility.

## Deployment handoff

Patricia only: copy grant-page-src/index.html -> index.html, grant-page-src/register.html -> register.html, grant-page-src/style.css -> style.css, grant-page-src/grant.js -> grant.js in existing Pages repo root. Keep deployed config.js unchanged, especially origin/rpId/credentialId. No deployment performed.

- `git diff --cached --check`: exit 0.

- Scoped commit `feat(grants): restyle passkey pages with blog palette (JAM-360)`: exit 0.

- `git bundle create /tmp/grant-page-jam360.bundle refs/heads/JamesMillerBlog/JAM-360-grant-page-style`: exit 0.

- `docker cp /tmp/grant-page-jam360.bundle orca-mac-docker-jam360-grant-style:/tmp/grant-page-jam360.bundle`: exit 0.

- Recipe App user bundle fetch: `git fetch /tmp/grant-page-jam360.bundle refs/heads/JamesMillerBlog/JAM-360-grant-page-style:refs/heads/JamesMillerBlog/JAM-360-grant-page-style`: exit 0.

- Recipe App user branch checkout: `git checkout JamesMillerBlog/JAM-360-grant-page-style`: exit 0.

- Copy PR body into recipe container: `docker cp /tmp/grant-page-pr-body.md orca-mac-docker-jam360-grant-style:/tmp/grant-page-pr-body.md`: exit 0.
