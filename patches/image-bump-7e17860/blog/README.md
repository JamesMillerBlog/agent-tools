# Blog repo image bump admin patch — main `7e17860` (JAM-349)

Inert admin patch for `JamesMillerBlog/blog`. Do **not** apply to `agent-tools`; Patricia applies this in a clean checkout of `JamesMillerBlog/blog`.

## Target files found via read-only `gh api`

Two blog workflows and one blog workflow test pin the old image (`sha256:a3b02e689dc80495fd54b374eb7c20cafafa1fc18c33b068258ed3f60b4f31fe`):

- `.github/workflows/grant-valid.yml` (line 39)
- `.github/workflows/sdlc.yml` (line 91)
- `scripts/release/sdlc-workflow.test.mjs` (line 83)

New pin:

```text
ghcr.io/jamesmillerblog/agent-tools/sdlc@sha256:c803f1446fc1528ef53e6339f0fcb34f88af848bd2bf70fe4620167fcf99fe20
```

## Admin apply commands (in `JamesMillerBlog/blog`)

```sh
git apply --check /path/to/agent-tools/patches/image-bump-7e17860/blog/image-bump.patch
git apply /path/to/agent-tools/patches/image-bump-7e17860/blog/image-bump.patch
git diff --stat
node --test scripts/release/*.test.mjs
```
