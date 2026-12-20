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
S3.4 receiver). The page patch in `patches/s3c/page-relay.patch` only adds the relay URL to the
page config and CSP; on relay success the page shows per-PR green ticks, on failure it falls back
to copy-to-clipboard. The relay never changes how `grant-valid` decides anything.

## Everything only James can do

These steps need James's GitHub/Cloudflare logins or his passkey. Patricia cannot do them; no
agent can:

1. Create the GitHub App `sdlc-grant-relay` and install it on exactly two repos (step a).
2. Create the Cloudflare API token and store it in the macOS Keychain (step b) — he types it,
   it is never pasted into chat or committed.
3. Run `relay/deploy.sh`, handing it the App private key from a local file (step c).
4. Tell Patricia the deployed relay URL (step d).
5. Approve the throwaway-PR test with his passkey (step e).

Everything else (editing `relay/wrangler.toml` public values, landing the page patch, making the
throwaway PR) Patricia or a worker can do.

## (a) Create the GitHub App `sdlc-grant-relay`

On github.com, as James: **Settings → Developer settings → GitHub Apps → New GitHub App**.

- **Name:** `sdlc-grant-relay`. **Homepage:** `https://james-miller-blog.github.io` (any URL works).
- **Webhook:** remove it — clear the URL and leave **Active** unchecked (this app never needs a
  webhook; if the form insists, `https://example.invalid` with Active off).
- **Repository permissions → Issues: Read & write. Nothing else.** No contents, no pull requests,
  no actions, no workflows, no administration, no metadata beyond the defaults GitHub forces.
- **Where can this app be installed:** JamesMillerBlog (account/org). After creation, install it
  via **Install App → Only select repositories →** `JamesMillerBlog/agent-tools` and
  `JamesMillerBlog/blog`, nothing else.
- Scroll down: **Generate a private key** — GitHub downloads `sdlc-grant-relay.<date>.pem`. Keep it
  anywhere local; step (c) reads it from that path. Never paste it into chat, never commit it.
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

## (b) Cloudflare API token (in the Keychain)

On dash.cloudflare.com (James's account): **My Profile → API Tokens → Create Token → Custom token**:

- **Permissions:** Account / **Workers Scripts: Edit**.
- If the relay will live at `grant.jamesmiller.blog` (recommended, next section): also
  **Account / Workers Routes: Edit** and **Zone / DNS: Edit** scoped to the single zone
  `jamesmiller.blog`.
- **Resources:** the one account. No other scopes. Create, copy the token once.

Store it in the macOS Keychain from a terminal — James types/pastes it at the hidden prompt
himself; it is never given to an agent, chat, or file:

```sh
security add-generic-password -s sdlc-grant-relay-cloudflare -a "$(whoami)" -w
```

(Press return; the prompt shows nothing while pasting; press return again.)
`relay/deploy.sh` reads it back only via `security find-generic-password -s
sdlc-grant-relay-cloudflare -w` at deploy time.

## (c) Run `relay/deploy.sh`

Prereqs (Patricia or a worker can do this part): Node 22+ locally, and edit the **public** values
in `relay/wrangler.toml`: set `APP_ID` to the App ID from (a) and `INSTALLATIONS_JSON` to the real
installation ID for both repos (one install on the org limited to the two repos is normal — use
the same ID twice). `CREDENTIAL_JSON` must stay byte-equal to `rules/grant-credential.json`
(a test enforces it; if the passkey is ever re-registered, update both).

Then James runs, from the repo root:

```sh
relay/deploy.sh                                   # deploys code + public vars
relay/deploy.sh --app-key ~/Downloads/sdlc-grant-relay.<date>.pem   # + sets the secret
```

The script refuses placeholder config, reads the Cloudflare token from the Keychain (never printed),
and pipes the App key from the file to `wrangler secret put` (never printed). One run with
`--app-key` is enough; the secret persists; re-run it only if the App key is regenerated.

**The relay URL.** Wrangler prints the `*.workers.dev` URL at deploy. Recommended instead:
`https://grant.jamesmiller.blog` — dash.cloudflare.com → your account → Workers & Pages →
`sdlc-grant-relay` → **Settings → Domains & Routes → Add → Custom domain**
`grant.jamesmiller.blog` (zone `jamesmiller.blog`, which is already on this account; Cloudflare
creates the DNS record). Either host works; the page patch (step d) assumes
`https://grant.jamesmiller.blog` and must be regenerated for a different host.

## (d) Tell Patricia the relay URL

Patricia then: lands `patches/s3c/page-relay.patch` (sets `relayUrl` in `grant-page-src/config.js`
and adds the relay host to `connect-src` in `index.html` — exactly
`https://api.github.com https://grant.jamesmiller.blog`, no other hosts). If the deployed relay is
a workers.dev URL instead, she substitutes that one host in both places before landing it. Then
she copies the page source to the Pages repo as usual. The patch touches nothing else in
`grant-page-src/` and will be rebased after item 61's (S3.4) page PR merges.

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
(admin patch territory), widening the token's custody from "James's Keychain only" to "GitHub,
too". Deploys are rare (this Worker changes only with a new relay feature) and are a two-command
local run that takes seconds. If James ever wants CI deploys anyway, it needs: a workflow file
(admin patch), a scoped Cloudflare token in repo secrets, and accepting that the token lives
outside the Keychain. Documented, deliberately not built.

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
