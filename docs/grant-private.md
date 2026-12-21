# JAM-360 — private, same-origin grant page

Status: configuration and tests only. **Not deployed.** Builds on restyle PR #63 (ce2132d).
No account, Access, DNS, IdP, OAuth, or secret-store change is made by building or testing.
James performs the account actions below; Patricia lands protected credential changes.

## What changes

The existing `sdlc-grant-relay` Worker serves `grant-page-src/` as static assets at
`https://grant.jamesmiller.blog/` and `/register.html`; `/grant` stays on that same origin.
`node relay/build-assets.mjs` deterministically copies the seven deployable files to
ignored `relay/assets/`. It changes only the copied CSP metadata, copied fetch credentials
(`same-origin`, so Access cookies are sent), and public configuration (`origin`, `rpId`,
`apiBase`, `relayUrl`). Source styling/markup is not edited. No secret enters the build.
The public credential ID remains discoverable (`null`) unless the public source config sets it.

Every Worker response, including assets, JSON errors, preflights, 404s and caught failures, has:

```text
Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'
```

This preserves the existing no-inline script/style rules, tightens network access to self,
and adds the framing restriction that Pages could not express in a response header.
Both pages have matching CSP metadata. No CORS response headers are emitted on this host.
Cloudflare-generated Access login/deny pages are outside this Worker's response handling.

`/api/github` is **not** a generic proxy. It accepts only GET of these two routes, for exactly
`JamesMillerBlog/agent-tools` or `JamesMillerBlog/blog` (the source config's allowed repos):

- `/api/github/repos/<allowed-repo>/pulls/<positive-integer>` with no query: title, state,
  merged/draft flags and head SHA only.
- `/api/github/repos/<allowed-repo>/commits/<40-lowercase-hex>/check-runs?per_page=100`:
  names/status/conclusions only, at most 100 checks. This is required by the existing page.

The proxy has no GitHub token at all: public GETs only, no browser headers/cookies forwarded,
no redirects, an 8-second fetch timeout, maximum 256 KiB upstream body (stream checked),
90 requests/IP/minute and 300 globally/minute per isolate, with bounded IP map. It projects
only page-used fields (strings at most 512 characters); upstream errors and headers are never
forwarded. Limit state is best effort per isolate, not a distributed WAF quota. Public GitHub
API quota may still be exhausted by shared egress; the page retains its existing refusal/copy
fallback. No new token, service token, service-auth policy, bypass or machine client to `/grant`.
The existing relay App secret remains in Cloudflare's secret store and is untouched.

`workers_dev = false`, `preview_urls = false`, hostname checks, and Worker-first assets
prevent a workers.dev/preview asset alias bypassing the Access-protected custom hostname.
Access protects **all paths**, including `/register.html`, `/api/github/*`, `/grant` and assets.
Never create a path-specific bypass. Keep the domain proxied through Cloudflare.

## James taps — execute later, not by workers

1. Run `npx --yes wrangler@4.176.0 login`; tap **Allow** in the browser. Do not run the old
   `relay/deploy.sh` for this migration; it has a different secret-upload workflow.
2. Create the Zero Trust organisation/team and GitHub OAuth app, then the GitHub IdP and
   one-account Access application below. Callback:
   `https://<team-name>.cloudflareaccess.com/cdn-cgi/access/callback`.
3. **Bootstrap invocation:** run `node relay/deploy-private.mjs` from this checkout. Old-origin
   credentials select bootstrap mode: pages and registration work, but no grant can verify.
4. Sign in to Access with James's GitHub account. Open
   `https://grant.jamesmiller.blog/register.html`, register a **new** passkey with user
   verification, and give the **public registration JSON** to Patricia. Old-origin passkeys
   cannot be migrated by editing their origin or rpId.
5. Patricia applies the origin/rpId admin patch and replaces the public credential from the
   real registration in **both repos**, as described in `patches/grant-private/README.md`.
   Update this checkout to that landed credential.
6. **Registered invocation:** run the same command, `node relay/deploy-private.mjs`.
   It supplies the new public credential to Wrangler without reading/uploading App/CA keys.
   Re-running with unchanged credential, assets and Worker inputs is a local no-op; the
   ignored deployment receipt is written only after successful Wrangler exit 0.

Two invocations of one deploy command are necessary: registration cannot happen until the
new origin serves `/register.html`. Do not delete the local deployment receipt between them.
The bootstrap must happen **after** the complete-hostname Access application is in place.
Wrangler uses the existing Worker App secret; never print or re-upload it.

## Exact dashboard setup

1. Cloudflare dashboard → **Zero Trust** → create organisation/team if absent. Note the
   team domain `<team-name>.cloudflareaccess.com` under **Settings → Team name and domain**.
2. GitHub (James's account) → **Settings → Developer settings → OAuth Apps → New OAuth app**.
   Name: `Private grant Access`; homepage: `https://<team-name>.cloudflareaccess.com`;
   callback: `https://<team-name>.cloudflareaccess.com/cdn-cgi/access/callback`.
   Register, then generate the client secret. Transfer it directly into Cloudflare, not into
   this repo, agent chat, logs, proof files or built assets.
3. Zero Trust → **Integrations → Identity providers → Add new identity provider → GitHub**.
   App ID = OAuth client ID; client secret = the generated OAuth secret. Save and test James's
   login. Record this GitHub IdP's UUID as `ACCESS_GITHUB_IDP_ID` (not a secret).
4. **Access controls → Applications → Create new application → Self-hosted and private →
   Add public hostname**. Name `Private passkey grant page`; domain `grant.jamesmiller.blog`;
   leave path empty (entire hostname). Session Duration **30 days** (`720h`).
5. Add **exactly one** policy, `James GitHub account only`, action **Allow**, session duration
   **30 days**. Include **Emails** = exactly the single verified email that GitHub returns
   for James's account (`ACCESS_JAMES_EMAIL`). Require **Login methods** = the GitHub IdP
   from step 3. No email domain, organisation/team, wildcard, Everyone, OTP or second account.
6. Enable **only GitHub** as an application login method. Enable instant authentication.
   Disable One Client authentication and OPTIONS preflight bypass. No service token, Bypass
   or Service Auth policy. Use HTTP-only cookies and SameSite Lax. Save/Create.
7. Verify the saved application protects the whole hostname and has one Allow policy and
   exactly one GitHub IdP. Only then perform the bootstrap invocation.

The generator validates variable shapes; it cannot prove a UUID is a GitHub IdP or that an
email belongs to James. James must verify those two facts in the dashboard before applying.
A GitHub IdP AND an exact single email are required, not either condition alone.

## Access configuration as code / exact API alternative

`relay/access.json` contains the reviewed template, including IdP type `github`. Render its
application payload offline (these example values are placeholders, not James's identity):

```sh
export ACCESS_GITHUB_IDP_ID='<GitHub-IdP-UUID-from-Cloudflare>'
export ACCESS_JAMES_EMAIL='<single-verified-email-returned-for-James-by-GitHub>'
node relay/access-config.mjs > /tmp/grant-access.application.json
```

Missing/multiple emails or invalid UUIDs exit nonzero. The render performs **no API calls**.
30 days is encoded as `720h` in both application and its sole Allow policy. API creation
supports inline application-exclusive policies; policy includes exact email and requires
`login_method.id` matching the sole allowed IdP.

After the GitHub OAuth app exists, an operator may create the IdP with:

```text
POST https://api.cloudflare.com/client/v4/accounts/{account_id}/access/identity_providers
Content-Type: application/json
{"name":"GitHub","type":"github","config":{"client_id":"<OAuth-client-ID>","client_secret":"<OAuth-client-secret>"}}
```

Prefer dashboard entry for the OAuth secret. If using API, prepare this body in an
operator-owned private file `/tmp/github-idp.private.json` (mode 0600), never in the repo.
Create an operator-owned curl config file referenced by `CF_API_CURL_CONFIG` containing
the Authorization header; never display that file or token, use shell tracing, or put it
in evidence. The operator needs Access Identity Providers Write for IdP creation and
Access Apps and Policies Write for application creation. `CF_ACCOUNT_ID` is public.
These commands **change the account** and are for James later, not workers:

```sh
curl --silent --show-error --fail --config "$CF_API_CURL_CONFIG" \
  --request POST --header 'Content-Type: application/json' \
  --data-binary @/tmp/github-idp.private.json \
  "https://api.cloudflare.com/client/v4/accounts/$CF_ACCOUNT_ID/access/identity_providers" \
  --output /tmp/github-idp.private-response.json
# Operator copies only result.id to ACCESS_GITHUB_IDP_ID, then renders the app above.
# Do not display the IdP response: it may contain OAuth configuration.
curl --silent --show-error --fail --config "$CF_API_CURL_CONFIG" \
  --request POST --header 'Content-Type: application/json' \
  --data-binary @/tmp/grant-access.application.json \
  "https://api.cloudflare.com/client/v4/accounts/$CF_ACCOUNT_ID/access/apps" \
  --output /tmp/grant-access.application-response.json
```

For an existing exact-hostname app, inspect its policy/IdP settings first; update with
`PUT /accounts/{account_id}/access/apps/{app_id}` and the same rendered body instead of
creating overlapping applications. Never replace an unrelated app. Remove private temporary
OAuth files through James's normal secure handling after use; no credential cleanup is run
by this repository.

## Proof and post-deploy verification

Offline commands (no login, deploy or account mutation):

```sh
node --test relay/private-page.acceptance.mjs
npx vitest run test/relay.test.js test/relay-github.test.js test/relay-golive.test.js test/grant-page.test.js test/grant-page-relay.test.js test/grant-page-presentation.test.js
node relay/build-assets.mjs
npx --yes wrangler@4.176.0 deploy --dry-run --config relay/wrangler.toml --outdir /tmp/grant-worker-dry-run
```

Acceptance covers deterministic copies and correct public origin/rpId, no external network
hosts in assets, CSP on pages and errors, same-origin POST without CORS, proxy allowlist,
method/body/rate limits and non-disclosure, Access policy shape, credential patch scope,
and no-op deployment fingerprint logic. Existing relay and page tests are unchanged.
Unit Asset binding is mocked; Wrangler dry-run checks real bundling/config, not live Access.
Live browser/Access behaviour is **not proven before James's taps**.

After deployment: unauthenticated/incognito visit redirects to Access, unrelated GitHub login
is denied, James alone can load both pages and all assets, browser network requests stay on
`grant.jamesmiller.blog`, response CSP matches above (including error routes), new passkey can
grant a throwaway open PR, and stale-head refusal/copy fallback still work. workers.dev and
preview aliases must not serve the app. Browser is the only client that POSTs `/grant`.

## Sources checked

- https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/self-hosted-public-app/
- https://developers.cloudflare.com/cloudflare-one/integrations/identity-providers/github/
- https://developers.cloudflare.com/api/resources/zero_trust/subresources/access/subresources/applications/methods/create/

Official docs fetched successfully during implementation. Search grounding was unavailable
(provider credits exhausted); API field names and callback were checked against these docs.
