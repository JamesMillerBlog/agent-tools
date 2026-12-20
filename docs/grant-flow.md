# Local one-approval grant flow (S3.4, JAM-358)

Goal: Patricia runs one command for a batch of PRs, James approves once with his NordPass passkey on this Mac,
and Patricia posts the signed grant as the GitHub app on each PR. Nothing is posted as James. The grant is
verified by `sdlc / grant-valid` itself (signature, exact head SHA, expiry), so every hop in between is untrusted.

```
bin/grant-request.sh repo#pr[@sha] ...   Patricia, on the Mac
   -> checks heads + readiness, opens https://james-miller-blog.github.io/?entries=...&exp=...&return=http://127.0.0.1:<port>/r/<nonce>
   -> James taps Approve (passkey)
   -> page navigates to the loopback receiver with the grant in the URL fragment
   -> receiver verifies for EVERY entry, writes ~/.sdlc/grants/<timestamp>.txt (0600)
bin/grant-post.mjs ~/.sdlc/grants/<file>.txt   Patricia: comments as the app, one container per repo
   -> sdlc / grant-valid turns green on each PR (issue_comment trigger, or the 5-minute schedule)
```

## One-time setup

### (a) Org Pages repo: DONE (by Patricia)

`James-Miller-Blog/James-Miller-Blog.github.io` exists: public, only James can write, the agent-sdlc-tools app is not
installed on it, Pages from `main` root, HTTPS enforced, `main` protected. `grant-page-src/` is copied there with
`config.js` origin and rpId set to `james-miller-blog.github.io`.

After the S3.4 PR merges, Patricia re-copies `grant-page-src/grant.js` into that repo (the page gained the
`entries`/`exp`/`return` request mode). Nothing else in the page changed. Until she does, the old page ignores
`entries` and shows its usage error.

### (b) Register the passkey (James, once, about 2 minutes)

1. On this Mac (or the phone) open `https://james-miller-blog.github.io/register.html`.
2. Tap **Create passkey**. When the browser asks, choose **NordPass** and confirm with its prompt.
3. Tap **Copy** under the JSON that appears and send it to Patricia (public data only: credential id and public key).
4. Patricia lands it as `rules/grant-credential.json` on `main` of both repos (protected path, admin PR), then puts
   the `credentialId` into `config.js` in the Pages repo.

Until `rules/grant-credential.json` is on `main`, `grant-request` refuses with "cannot read rules/grant-credential.json".

### (c) Admin steps only Patricia/James can do (not part of this PR)

- James: steps (b)1-3 above.
- Patricia (admin): land `rules/grant-credential.json` in both repos; set `credentialId` in the Pages repo `config.js`;
  re-copy `grant.js`; apply `patches/s3b/agent-tools.grant-valid-trigger.patch` and
  `patches/s3b/blog.grant-valid-trigger.patch` (`git apply`, adds the `issue_comment` trigger).
- Anyone: the agent-sdlc-tools app already comments on PRs (its `pull_requests: write` permission covers PR comments).
  If GitHub answers 403, `grant-post` prints the exact permission list from the `X-Accepted-GitHub-Permissions` header.

## Each grant

Patricia runs, on the Mac, for example:

```sh
bin/grant-request.sh JamesMillerBlog/agent-tools#51 JamesMillerBlog/blog#150 --exp-hours 2
```

- Each entry is `repo#pr` or `repo#pr@sha`. Only `JamesMillerBlog/agent-tools` and `JamesMillerBlog/blog`, 1 to 10
  entries. The command looks up the current head from the public GitHub API and refuses if `@sha` is not that head.
- It refuses, naming the PR, unless checks are green and no review thread is unresolved (the `pr-ready` logic, run in a
  recipe container with the app token; `sdlc / grant-valid` itself is ignored). Default expiry 2 hours, at most 24.
- It opens the grant page in the browser and waits up to 10 minutes.

**What James sees:** a page titled "Approve merge grant" listing every PR (repo, number, title, full head SHA, checks)
and "Grant expires <time>". If any PR was refused or its head moved, the button is hidden and nothing can be signed.

**What James does:** read the list, tap **Approve with passkey** once, confirm in NordPass. That is the only action.

The page then sends the grant to the local receiver (`127.0.0.1`, tab says "Grant accepted. You can close this tab.").
The terminal prints `Grant saved: ~/.sdlc/grants/<timestamp>.txt`. Then Patricia runs:

```sh
bin/grant-post.mjs ~/.sdlc/grants/<timestamp>.txt
```

It re-verifies the grant against `rules/grant-credential.json` on `main` and the current heads, refuses if any head
changed, then posts the same line as a comment on each PR as the app. A push after approval voids the grant.

If the return address is missing or not the strict loopback form, the page ignores it and shows the grant line with a
**Copy** button instead.

## Security notes

- Receiver: `127.0.0.1` only, random port, 256-bit nonce in the path, Host and Origin checked, one POST (any outcome
  closes it), 16 KB cap, 10 minute timeout. It writes nothing unless the grant verifies for every requested entry with the
  heads fetched at that moment. The grant never reaches a server: it travels in the URL fragment.
- The page accepts `return` only as `http://127.0.0.1:<port>/r/<43-char nonce>`; any other value is ignored.
- Page CSP is unchanged: `connect-src https://api.github.com`, `form-action 'none'`. Navigation is not limited by either.
- No GitHub token is read, printed or logged on the host. Heads and `grant-credential.json` come from the public API
  without credentials; readiness and posting run in disposable recipe containers with their own repo-scoped app token.
- Safari/Chrome may show a notice when an https page navigates to `http://127.0.0.1`. Loopback is treated as secure,
  so it normally passes silently. If it is blocked the page still shows the grant line to copy; save it to a file and
  run `grant-post.mjs` on it.
