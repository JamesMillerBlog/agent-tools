# Worker GitHub token (S0-T3a / JAM-335)

Host-side tooling for the `agent-sdlc-tools` GitHub App. James creates and installs
this App (J1); workers must not create it on his behalf.

## Permission and identity contract

The manifest and each installation-token request use exactly:

```json
{
  "contents": "write",
  "pull_requests": "write",
  "metadata": "read",
  "checks": "read",
  "statuses": "read",
  "actions": "read"
}
```

No `workflows` or `administration`. Install on **blog and agent-tools only**.
The App must not be a branch-rules bypass actor. Tokens last about one hour;
refresh before expiration. Each mint request names exactly one repository.
The tool verifies the installation owner and App ID before minting, then checks
returned permissions, expiration and repository scope before releasing a token.

**Honest limits:** contents:write can merge unless server-side rules prevent it.
J4's approval, code-owner and required-check rules provide that restriction;
this tool does not claim REQ-GRANT-08. Likewise a token cannot prevent direct
REST PR creation: the image's gh shim and CI marker check provide separate
REQ-TOOLS-02 AC-2 controls. This subtask is groundwork only.

## J1 steps (verbatim from S0 plan)

Run `sdlc token app-manifest --open`: it writes a local HTML file that auto-POSTs the manifest to `https://github.com/settings/apps/new` and opens it in the browser. James approves; GitHub redirects to a localhost callback that `sdlc` serves, and `sdlc` exchanges the code (`POST /app-manifests/{code}/conversions`) to get the app id and PEM, storing the PEM straight into Keychain (fallback: manual form at Settings > Developer settings > GitHub Apps > New, with the section 2 permissions, then download the key). Then **Install** on `blog` + `agent-tools` only. Download the private key, then run `security add-generic-password -s sdlc-worker-app-key -a JamesMillerBlog -w "$(cat ~/Downloads/<key>.pem)"` and delete the .pem. Run `sdlc token configure --app-id <id> --installation-id <id>`. Verify with `sdlc token mint --repo JamesMillerBlog/blog --json | jq .ok`.

Prefer the automated manifest path: it already saves the generated PEM, so no
second key download/import is needed. The quoted manual fallback above is
preserved as requested, but exposes the PEM briefly in process arguments and
leaves a downloaded secret until deleted. Do not capture terminal commands,
process listings or shell tracing while importing a manual key. Automated import
uses `security -i` with hexadecimal password data through **stdin**, never argv,
environment or a persistent PEM file. No Keychain reads/writes happen merely
when printing the manifest.

## Commands

```sh
sdlc token app-manifest --json
sdlc token app-manifest --open
sdlc token configure --app-id 123 --installation-id 456 --json
sdlc token mint --repo JamesMillerBlog/blog --json
```

`--open` is interactive human-mediated registration, not a dry run. It binds an
OS-assigned port on `127.0.0.1`, opens a mode-0600 temporary auto-post form,
checks random callback state and exchanges the code server-side. It times out
after ten minutes waiting for approval and removes the form and listener on
completion/failure. No App registration is performed by tests.

Successful registration stores only `app_id` in config and clears any old
`installation_id`. Install the App, copy the installation ID from its installation
settings URL, then configure both IDs. A Keychain failure leaves config unchanged.
If conversion succeeds but local storage fails, inspect the existing App settings
and use manual recovery instead of blindly registering another App.

Config lives at `~/.config/sdlc/config.json`, or
`$XDG_CONFIG_HOME/sdlc/config.json` when set; `SDLC_CONFIG` overrides the
path across `sdlc config`, `sdlc status`, `sdlc token`, and `bin/start-agent`
(via `configPath` in `src/lib/sdlc-config.js`). Configure preserves unrelated
fields, writes atomically with mode 0600, and uses `app_id` and `installation_id`
as decimal strings. These IDs are not secrets. Keychain uses service
`sdlc-worker-app-key`, account `JamesMillerBlog`. Mint/registration require macOS;
printing manifests and configuring IDs do not.

## Repository allowlist

The App installation can cover more repositories than are SDLC-ready (for
example blog-content and welsh-app). `mint` therefore refuses any repository
not listed in config `allowed_repos`, before it reads the Keychain or calls
GitHub, and exits 1 with `Refusing to mint for owner/repo: not in allowed_repos`.
A missing, empty or malformed list fails closed for every repository.

Add a repository only after `sdlc setup-repo --check` passes for it. Edit the
config by hand (keep mode 0600); `configure` and registration preserve the list:

```json
{
  "app_id": "123",
  "installation_id": "456",
  "allowed_repos": ["JamesMillerBlog/blog", "JamesMillerBlog/agent-tools"]
}
```

Matching is case-insensitive on the exact `owner/repo`.

Normal mint output contains **metadata only**:

```json
{"ok":true,"command":"token","data":{"token_expires_at":"2030-01-01T01:00:00Z","repo":"JamesMillerBlog/blog","permissions":{"contents":"write","pull_requests":"write","metadata":"read","checks":"read","statuses":"read","actions":"read"}},"errors":[]}
```

`mint --repo owner/repo --raw` is the **explicit secret-output escape hatch**
for host-side delivery; never run it in an interactive/logged terminal. It emits
only the token and newline, and cannot combine with `--json`. Never put the token
in Docker environment, docker run argv, persistent files, logs or PR proofs.
Never provide James's own gh token to a container. Recipe tooling should import
`mintInstallationToken(repo, options)` and pipe its `token` directly into a
container's tmpfs `/run/sdlc/token` via docker exec stdin. Refresh by re-minting
and replacing that tmpfs file; do not print the helper's returned object.

## Router and recipe integration

`src/commands/token.js` exports `run(args, {json,cwd,env,stdout,stderr})`, returning
`{data, errors: string[], exitCode}`. T2's router removes `--json` and owns the
standard JSON envelope. Exit 0 means success, 1 operational failure, 2 usage error.
`--raw` writes through the `context.stdout(text)` function, then returns null data.
The router buffers that output and emits it instead of default human-readable
rendering. No T2-owned files are changed by the token commit.

Additional exports: `appManifest()`, `PERMISSIONS`, and
`mintInstallationToken(repo, {env, fetchImpl, now, processRunner, platform})`.
The latter returns `{token, token_expires_at, repo, permissions}` for **trusted
host code only**. Injected services are programmatic test seams, not CLI flags;
the CLI always uses `https://api.github.com` with redirects disabled.

Branch created from `s0/skeleton`, then rebased onto `s0/cli-core` after T2
pushed its router. PR targets `s0/skeleton` by coordinator instruction. James
retargets it to `s0/cli-core` at merge time; until then the PR includes inherited
T2 commits. Router tests use real dynamic loading for manifest and invalid mint
arguments. Mint/raw rendering uses the real router with an injected handler
wrapping stubbed GitHub and Keychain services; it does not prove live minting.

## Proofs

```sh
npx vitest run test/token.test.js
sdlc token app-manifest --json | jq '.data.manifest.default_permissions'
```

Without a global install, put this checkout's executable on PATH:

```sh
PATH="$PWD/bin:$PATH" sdlc token app-manifest --json | jq '.data.manifest.default_permissions'
```

Tests generate an ephemeral RSA test key in memory, use fixture-backed GitHub
responses and fake Keychain/browser subprocesses, and isolate config in temp
directories. They do not use real keys/tokens, create an App, or touch Keychain.

References: [manifest registration](https://docs.github.com/en/apps/sharing-github-apps/registering-a-github-app-from-a-manifest),
[installation token API](https://docs.github.com/en/rest/apps/apps#create-an-installation-access-token-for-an-app),
[App JWT](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-json-web-token-jwt-for-a-github-app).
