# Private grant page — Cloudflare Access setup sheet (JAM-360)

This sheet describes how to put Cloudflare Access in front of the private grant page using either **One-time PIN** (default) or **GitHub OAuth**, both restricted to James's single account with a **24-hour session** and an explicit default deny.

No real account ID, email address, hostname, client secret, or token belongs in this repository. Real values live only in a local untracked JSON file passed with `--config`.

---

## What the scripts do

### `scripts/cloudflare-access-setup.mjs`

- **Idempotent and safe by default:** running without `--apply` is a **dry run**. It validates the config and prints the planned API calls without touching Cloudflare or reading secrets.
- **One login method at a time:** choose `--idp otp` (One-time PIN) or `--idp github` (GitHub OAuth) in the config or via CLI flag. Mixing both in one config is refused.
- **Strict policy rules:** refuses any config with multiple emails, wildcards (`*`), email domain rules, `"everyone"`, service tokens, bypass rules, org/team rules, or embedded client secrets.
- **Whole-hostname protection:** creates or updates a `self_hosted` Access application covering the entire hostname (grant page, `/register.html`, `/api/github/*`, `/grant`, and assets) with:
  - Session duration: **`24h`**
  - Exactly **one Allow policy** matching James's single email (and requiring the chosen IdP's `login_method`)
  - An explicit **Default deny** policy (precedence 2)
- **No secret leaks:** reads the Cloudflare API token in-process from `CLOUDFLARE_API_TOKEN` or `wrangler auth token`, and (for `--idp github` when creating the IdP) reads the OAuth client secret from `GITHUB_OAUTH_CLIENT_SECRET` / `CLOUDFLARE_GITHUB_CLIENT_SECRET` or a hidden stdin prompt. Tokens, secrets, and full email addresses are never printed, logged, written to disk, or passed in argv.

Placeholder templates (copy outside the repo before filling in real values):

- OTP: `relay/cloudflare-access.config.example.json`
- GitHub: `relay/cloudflare-access.github.config.example.json`

Example dry-run commands (no changes made):

```sh
node scripts/cloudflare-access-setup.mjs --config /path/to/local-otp-config.json --idp otp
node scripts/cloudflare-access-setup.mjs --config /path/to/local-github-config.json --idp github
```

After the coordinator reviews the dry-run output, apply with `--apply` (do **not** run `--apply` before review):

```sh
node scripts/cloudflare-access-setup.mjs --config /path/to/local-config.json --apply
```

### `scripts/cloudflare-access-check.mjs`

Verifies the page without credentials:

- **Before Access (baseline):**
  ```sh
  node scripts/cloudflare-access-check.mjs --url https://<grant-hostname>/ --expect-open
  ```
- **After Access (protected):**
  ```sh
  node scripts/cloudflare-access-check.mjs --url https://<grant-hostname>/ --team-domain <team-name>.cloudflareaccess.com
  ```

Checks: redirect to the team's Access login (or Access login page itself), no grant-page content marker in the unauthenticated body, unauthenticated relay `POST /grant` refused (not 2xx), no `Access-Control-Allow-Origin: *` wildcard, and required security headers (`Content-Security-Policy`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`).

---

## What it needs from James

- **For both options:** his Cloudflare account ID, the grant page hostname, the Zero Trust team domain (`<team-name>.cloudflareaccess.com`), and his single email address placed in the **local untracked config file**.
- **For Option A (One-time PIN):** nothing else beforehand — just tap the PIN email when he opens the page.
- **For Option B (GitHub OAuth):** create a GitHub OAuth app (steps below), put its **Client ID** and his GitHub username (`githubLogin`) in the local untracked config file, and enter the **Client Secret** directly into the script prompt (or env var) when `--apply` runs — never into chat or a repo file.

---

## Morning clicks for James

### Option A — One-time PIN (email code)

1. Open the grant page URL (or `/register.html` after Patricia deploys it).
2. Enter your single email address on the Cloudflare Access screen.
3. Open the email from Cloudflare and read the one-time PIN.
4. Enter the PIN in the browser to sign in.
5. Open `/register.html`, re-register your passkey (Face ID / Touch ID / hardware key), and send the **public registration JSON** to Patricia.

> **Daily session expiry:** Because the Access session duration is **`24h`**, you will need to enter a fresh email PIN once a day when your session expires.

### Option B — GitHub OAuth

1. On GitHub, go to **Settings → Developer settings → OAuth Apps → New OAuth App**.
   - **Application name:** `Private grant Access`
   - **Homepage URL:** `https://<team-name>.cloudflareaccess.com`
   - **Authorization callback URL:** `https://<team-name>.cloudflareaccess.com/cdn-cgi/access/callback`
2. Click **Register application**, then click **Generate a new client secret**.
3. Give the **Client ID** (not secret) in the local untracked config file along with `githubLogin` and your verified GitHub email.
   - Note: Cloudflare Access matches the **verified email returned by GitHub** (or your `@users.noreply.github.com` email if your GitHub email is private) together with `login_method: GitHub`. It does not evaluate a bare GitHub username by itself in the policy JSON.
4. When the setup script runs with `--apply`, paste the **Client Secret** straight into the script's hidden prompt (never into chat, a repo file, or a command-line argument).
5. Open the grant page URL (or `/register.html` after Patricia deploys it), sign in with GitHub, re-register your passkey, and send the **public registration JSON** to Patricia.

> **Daily session expiry:** With `session_duration: "24h"`, you will re-authenticate once a day when the Access session expires.

---

## Rollback

To remove Access protection from the hostname:

1. In the Cloudflare dashboard, go to **Zero Trust → Access controls → Applications**.
2. Find the app named `Private passkey grant page` (matching the grant page hostname).
3. Delete that Access application.

Deleting the Access app immediately removes the login gate from the hostname; it does not delete the Worker or the identity provider.

---

## What is NOT automated

- Anything in a GUI (browser clicks, creating the Zero Trust organisation/team if it does not already exist, tapping **Allow** in `wrangler login`).
- Creating the GitHub OAuth app and generating its client secret (Option B only).
- Entering the one-time PIN from email or signing in with GitHub.
- Registering the new passkey at `/register.html` and copying the public registration JSON.
- Deploying the Worker (`node relay/deploy-private.mjs` — Patricia runs those deploys).
- Editing protected credential files (`rules/grant-credential.json`, etc.).
