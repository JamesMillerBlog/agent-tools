# Relay setup (S3.7) — one-tap grant posting via Cloudflare

`sdlc-grant-relay` is a Cloudflare Worker on James's **existing** Cloudflare account (the one that
already hosts `jamesmiller.blog` DNS). The grant page on James's phone POSTs the signed
`sdlc-grant-v2` line to it; the relay verifies the passkey signature (same code as
`sdlc / grant-valid`), confirms each PR is open at the signed head, and posts the line (hidden in a short readable comment, see `docs/grant-comment.md`) as a PR
comment through a dedicated GitHub App. One tap, no paste.

**Custody decision James already approved:** the Worker holds exactly one secret — the private key
of the new, separate GitHub App `sdlc-grant-relay` — in the Cloudflare secret store, so it leaves
this Mac. The worst a fully compromised relay can do is post comments on
`JamesMillerBlog/agent-tools` and `JamesMillerBlog/blog` (spam, or denial by flooding rate
limits): it cannot forge a grant, because `sdlc / grant-valid` in each repo re-verifies the
WebAuthn signature itself against `rules/grant-credential.json` (protected path) and ignores who
posted. The relay key is a different app from the agent-sdlc-tools key, with `issues: write` only,
and it never sits in the container, the repo, CI, or any agent's hands.

## Live deployment (JAM-358)

- **URL:** `https://grant.jamesmiller.blog/grant` (Worker custom domain, zone `jamesmiller.blog`;
  `routes` in `relay/wrangler.toml`).
- **GitHub App:** `sdlc-grant-relay`, App ID `6317207`, installation ID `195383939` (installed on all
  `JamesMillerBlog` repos, Issues: write only). Both ids are public and live in `relay/wrangler.toml`.
- **Secret:** only `RELAY_APP_PRIVATE_KEY`, set on the Worker. Nothing secret is in the repo.
- **Page:** `grant-page-src/config.js` has `relayUrl = "https://grant.jamesmiller.blog"` and
  `index.html` `connect-src` is exactly `https://api.github.com https://grant.jamesmiller.blog`.
  `register.html` keeps `https://api.github.com` only.

## Grant request end to end (with S3.4)

1. Patricia runs `bin/grant-request.sh` with the PR list (item 61, S3.4) — this builds the grant
   link for 1–10 PRs and sends it to James's phone via Orca.
2. James opens the link, checks the PRs (title, head, checks are fetched live by the page), taps
   **Approve** once, passkey/Face ID prompts, done — no paste.
3. The page POSTs the signed line to the relay; the relay verifies and posts one comment per PR.
4. The `issue_comment` trigger (S3.4) re-runs `sdlc / grant-valid` within seconds; it turns green
   at the signed head.
5. Patricia's `bin/pr-ready.sh` goes green for those PRs; she merges. Nothing was pasted anywhere.

**What changes in S3.4's loopback receiver: nothing.** It stays exactly as built and remains the
**offline fallback**: if the relay is unreachable, refuses, or is ever deleted, the page still
shows the signed line with the copy button, and James pastes it manually as before (or uses the
S3.4 receiver). After signing, the page POSTs `{line}` as JSON to `relayUrl + "/grant"`; on relay
success it shows a tick per PR from the relay's per-entry results (`posted` or `skipped`), on
partial failure it marks the failed PRs with the reason, and on a refusal or network failure it
shows the error and leaves the line with the copy button (copy-to-clipboard fallback). The relay never changes how `grant-valid` decides anything.

## Everything only James can do

These steps need James's GitHub/Cloudflare logins or his passkey. Patricia cannot do them; no
agent can:

1. Create the GitHub App `sdlc-grant-relay` and install it on exactly two repos (step a).
2. Log in to Cloudflare with `wrangler login` in his browser, and log out afterwards (step b).
3. Run `relay/deploy.sh`, handing it the App private key from a local file (step c).
4. Tell Patricia the deployed relay URL (step d).
5. Approve the throwaway-PR test with his passkey (step e).

Everything else (editing `relay/wrangler.toml` public values, the page config, making the
throwaway PR) Patricia or a worker can do. Steps 1 to 4 are done (see Live deployment).

## (a) Create the GitHub App `sdlc-grant-relay`

On github.com, as James: **Settings → Developer settings → GitHub Apps → New GitHub App**.

- **Name:** `sdlc-grant-relay`. **Homepage:** `https://james-miller-blog.github.io` (any URL works).
- **Webhook:** remove it — clear the URL and leave **Active** unchecked (this app never needs a
  webhook; if the form insists, `https://example.invalid` with Active off).
- **Repository permissions → Issues: Read & write. Nothing else.** No contents, no pull requests,
  no actions, no workflows, no administration, no metadata beyond the defaults GitHub forces.
- **Where can this app be installed:** JamesMillerBlog (account/org). After creation, install it
  via **Install App**. (The live install covers all `JamesMillerBlog` repos; the relay still only
  accepts the two repos in `INSTALLATIONS_JSON`.)
- Scroll down: **Generate a private key** — GitHub downloads `sdlc-grant-relay.<date>.pem`. Keep it
  anywhere local; step (c) reads it from that path. Never paste it into chat, never commit it.
  **Key format:** GitHub issues **PKCS#1** (PEM label `RSA PRIVATE KEY`). The Worker accepts
  that as-is and also PKCS#8 (PEM label `PRIVATE KEY`); no conversion step is needed.
- Note the **App ID** (top of the app settings page, a number) and the **installation ID**: open
  `https://github.com/settings/installations`, the *Configure* link for this app points at
  `https://github.com/settings/installations/<ID>` — that number is the installation ID.

**Why Issues:write should be enough (and how the claim is tested):** the relay posts PR comments
through `POST /repos/{repo}/issues/{pr}/comments` — the issues API, which GitHub documents as
serving comments on issues *and pull requests*. PR comments through the *pulls* API (review
comments) would need Pull requests:write; the relay never uses that API. This claim is verified
for real in step (e): if the first relayed comment is refused with HTTP 403, add
**Pull requests: Read & write** as the only permitted addition, redeploy, and re-test. Do not add
anything else.

## (b) Log in to Cloudflare (wrangler OAuth, no stored token)

No API token and no Keychain item are used. James logs wrangler in through the browser, deploys,
then logs out:

```sh
npx wrangler login      # opens the browser; approve for the existing account
# ... deploy (step c) ...
npx wrangler logout     # drops the local OAuth session
```

The OAuth login covers Workers scripts, routes and the custom-domain DNS record. Nothing from the
login is read, printed or stored by `relay/deploy.sh`.

## (c) Run `relay/deploy.sh`

Prereqs: Node 22+ locally. The **public** values in `relay/wrangler.toml` are already set
(`APP_ID = "6317207"`, installation ID `195383939` for both repos, the `grant.jamesmiller.blog`
route). `CREDENTIAL_JSON` must stay byte-equal to `rules/grant-credential.json`
(a test enforces it; if the passkey is ever re-registered, update both).

Then James runs, **from the repo root** (`main` in `relay/wrangler.toml` is relative to that file,
so the command below works from there):

```sh
npx wrangler deploy --config relay/wrangler.toml                    # code + public vars + route
relay/deploy.sh                                   # same, with placeholder checks
relay/deploy.sh --app-key ~/Downloads/sdlc-grant-relay.<date>.pem   # + sets the secret
```

Check the build without any login: `npx wrangler deploy --config relay/wrangler.toml --dry-run
--outdir /tmp/relay-out`.

The script refuses placeholder config, uses the wrangler session from (b), and pipes the App key
from the file to `wrangler secret put` (never printed). One run with
`--app-key` is enough; the secret persists; re-run it only if the App key is regenerated.

**The relay URL.** `https://grant.jamesmiller.blog`, created by the `routes` entry in
`relay/wrangler.toml` (`custom_domain = true`, zone `jamesmiller.blog` on the same account).
Wrangler creates the DNS record on deploy; nothing to click in the dashboard.

## (d) Page config

Already landed in `grant-page-src` (not a patch): `relayUrl` in `config.js` and the relay host in
the `index.html` `connect-src`, exactly `https://api.github.com https://grant.jamesmiller.blog`, no
other hosts. `patches/s3c/page-relay.patch` is retired (redundant now that the change is in the
source). Copy the page source to the Pages repo as usual.

## (e) Test with a harmless throwaway PR

1. Anyone opens a trivial throwaway PR in `JamesMillerBlog/agent-tools` (docs-only typo is fine).
2. Patricia runs `bin/grant-request.sh` for it, or just sends the grant link
   `https://james-miller-blog.github.io/?pr=JamesMillerBlog/agent-tools%23<number>`.
3. James opens it on the phone and approves with the passkey.
4. Pass: a comment appears on the PR from the `sdlc-grant-relay[bot]` account with the exact fixed
   template + grant line, `sdlc / grant-valid` turns green within a minute, and the page shows a
   per-PR green tick. No comment on any other PR, no paste anywhere.
   - If the comment POST was refused 403: see the permission note in (a).
5. Close the throwaway PR.

## CI deploy is NOT recommended (and does not exist here)

There is no CI deploy workflow and there must not be one by default: it would require a
`CLOUDFLARE_API_TOKEN` stored in GitHub repo secrets **and** an edit to `.github/workflows/**`
(admin patch territory), widening the token's custody from "James's local wrangler login only" to "GitHub,
too". Deploys are rare (this Worker changes only with a new relay feature) and are a two-command
local run that takes seconds. If James ever wants CI deploys anyway, it needs: a workflow file
(admin patch), a scoped Cloudflare token in repo secrets, and accepting that the token lives
outside the local wrangler login. Documented, deliberately not built.

## Rate limiting (documented behaviour)

The Worker rate-limits in memory: **5 requests/min per IP** and **30/min globally**, fixed 60 s
window, checked before any parsing or GitHub call. This is per-isolate and best-effort (Workers
isolates restart freely) — it stops casual floods and accidental retry loops, not a determined
attacker. That is acceptable in this threat model: an attacker who floods only wastes the relay's
own quota and can at worst spam/deny comments — never forge a grant. The production-grade options
(a Cloudflare WAF rate-limiting rule on the route, or a rate limit binding) are available on the
dashboard if ever wanted; not required.

## Security properties (recap)

- The relay only posts a line whose WebAuthn signature verifies against
  `rules/grant-credential.json` data (same public key, configured as a public Worker var), for
  open PRs whose CURRENT head equals the signed sha, 1–10 entries, exp within 24 h.
- One bad entry → no comment on ANY entry (all-or-nothing before posting).
- Comment bodies are a fixed template; only the verified line varies; identical comment already
  present → skip (idempotent).
- Responses report per-entry results only; no token, key or grant line is ever logged or echoed.
- Only CORS origin allowed: `https://james-miller-blog.github.io`. Body cap 16 KB.
- The App token is minted per request (short-lived installation token) and never stored.
