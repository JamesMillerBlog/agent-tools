# Admin Patches for [JAM-421](https://linear.app/james-miller-home-lab/issue/JAM-421) (`fix-grant-page-aa104e0`)

These unified diffs fix the two [`aa104e0`](https://github.com/JamesMillerBlog/agent-tools/commit/aa104e02808385a94361cdaf0eb1676d19f8705b) grant-page defects found in blind review [JAM-416](https://linear.app/james-miller-home-lab/issue/JAM-416). Because `relay/**` is exception-route, they must be applied by an admin on `main`.

## Apply Order

1. `relay-private-page.patch` — updates `publicGithub` in `relay/private-page.mjs` to project validated `id` (safe integer or `null`), `started_at`, and `completed_at` on `/check-runs` responses without leaking arbitrary upstream fields.
2. `relay-contract-page.patch` — updates `parseContractRequest` in `relay/contract-page.js` to strip control/bidi/invisible characters, trim, and cap `request.title` at 200 characters, and updates `renderContract` to label it `"Linear title (unverified link metadata)"`.

## Commands

```sh
git apply --check patches/fix-grant-page-aa104e0/relay-private-page.patch \
  patches/fix-grant-page-aa104e0/relay-contract-page.patch

git apply patches/fix-grant-page-aa104e0/relay-private-page.patch \
  patches/fix-grant-page-aa104e0/relay-contract-page.patch
```

## Post-Apply Asset Rebuild & Deploy

After applying both patches on `main`, rebuild the grant-page relay assets and redeploy the Cloudflare Worker:

```sh
node relay/build-assets.mjs
npx wrangler deploy --config relay/wrangler.toml
```

## Rollback

```sh
git revert <apply-commit>
```

Or before committing:

```sh
git apply -R patches/fix-grant-page-aa104e0/relay-contract-page.patch \
  patches/fix-grant-page-aa104e0/relay-private-page.patch
```
