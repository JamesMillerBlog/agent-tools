# Privacy gate (`sdlc privacy`)

Stops secrets and private details from reaching commits, PR text and pushed history.

| Subcommand | Scans |
| --- | --- |
| `scan-staged [--message-file F]` | staged paths and added lines, plus the commit message file |
| `scan-text [--file F] [--label L]` | text from a file or stdin (PR titles and bodies) |
| `scan-history [PATH]` | every commit of the repo at PATH: messages, author identities, paths, added lines |
| `install-hook [--force]` | writes `pre-commit` and `commit-msg` hooks that call the scans above |

`--secrets-only` skips the denylist (CI mode). Exit codes: 0 clean, 1 finding or gate error, 2 usage.

## Detectors

- **Secrets:** [gitleaks](https://github.com/gitleaks/gitleaks). Missing or failing gitleaks fails closed.
  The image installs a pinned, checksum-verified release (`image/install-gitleaks.mjs`).
- **Private terms:** host denylist at `~/.config/sdlc/private-terms` (override with `SDLC_PRIVATE_TERMS`).
  Authenticated recipe create copies it over Docker stdin to `/run/sdlc/private-terms` in tmpfs,
  mode 0600. Recipe sets `SDLC_PRIVATE_TERMS=/run/sdlc/private-terms` inside the container;
  it is a safe path-only environment value, not list contents. Missing file fails closed.
  One case-insensitive substring per line; blank lines and `#` comments ignored. The file must be a regular
  file with mode `0600` (no group or world access) and contain at least one term. Missing, unreadable,
  loose-mode or empty denylist fails closed.

Output reports locations only: kind, where (`diff`, `message`, `author`, `path`, `title`, `body`, `proof`),
file, commit, line, and the denylist **line number**. It never prints a term, a secret, or a path that
contains a term (shown as `(redacted path)`).

## Where it runs

1. `sdlc privacy install-hook` in each clone (pre-commit and commit-msg).
2. `sdlc pr open` scans title, body, proof files and the commits it would push before pushing, and refuses on a hit.
3. `sdlc ci gate` (the reusable `gate.yml`) runs a secrets-only scan of the PR title, body and commit messages.
   It needs the checkout to have history (`fetch-depth: 0`).

## Image

The image installs gitleaks, so the pinned image digest must be rebuilt and repinned (T12 style) before the
reusable gate can run `privacy-secrets`. Until then the gate in a caller repo fails closed.
