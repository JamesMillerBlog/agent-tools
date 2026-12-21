# authtest-computer: throwaway test plan (JAM-349)

A disposable third computer for one question: can an Orca account sign-in credential live on
tmpfs inside a container, so that it never lands in the container's writable layer?

`authtest-computer` is separate from `sdlc-computer` and `keith-computer`. It shares none of
their container, instance id, ports or state.

| field          | value                                                        |
| -------------- | ------------------------------------------------------------ |
| container      | `orca-mac-docker-authtest-computer`                          |
| instance id    | `authtest-computer`                                          |
| transport port | `17698` (control `17699`)                                    |
| state dir      | `~/.config/sdlc/computers/authtest-computer/`                |
| host binds     | none (no vault, no bot home); only the `/run/sdlc` tmpfs     |
| credentials    | no Claude credential, no OpenCode key, no git credential helper |

Create still needs the same GitHub App token every computer needs, to clone the repo and run
the install. That token lives on tmpfs at `/run/sdlc/token` like on the others.

## Who does what

Only a human runs `orca auth login`. No script, worker or agent signs in, and nothing in this
repo reads, prints or stores the credential. The steps below list file names and modes only,
never file contents.

## Egress

Egress is limited like `keith-computer`: TCP 443 to the reviewed base list (`api.anthropic.com`,
`api.github.com`, `api.linear.app`, `github.com`) and nothing else. The Orca account login hosts
are **not** in that list and nothing adds them for you.

`SDLC_AUTHTEST_EXTRA_EGRESS` is empty by default. If sign-in needs more hosts, the human sets it
when running `create` (or `restart`, which rewrites the allowlist) to a comma or space separated
list of bare hostnames:

```sh
SDLC_AUTHTEST_EXTRA_EGRESS="login.example.com,auth.example.com" \
  node bin/container-computer.mjs create --name authtest-computer
```

Each entry must be a bare hostname: no wildcard, IP, scheme, port, path, `localhost` or
`host.docker.internal`. A bad value fails before any Docker call. Take the real host names from the
sign-in failure, not from a guess.

## Lifecycle

```sh
node bin/container-computer.mjs create  --name authtest-computer
node bin/container-computer.mjs status  --name authtest-computer
node bin/container-computer.mjs restart --name authtest-computer
node bin/container-computer.mjs destroy --name authtest-computer
```

`create` takes no `--bot-home` or `--vault-root`; `prove`, `plan`, `probe`, `checks` and
`rollback` are refused for this profile. Names match exactly: `authtest`,
`authtest-computer-2` and the like are rejected.

`destroy` removes only this computer's own things: the container, any Docker volumes mounted on
that container, `~/.config/sdlc/computers/authtest-computer/`, its proof marker and its token
watcher log. It never touches the other two computers.

## The test

1. Create the computer. Pair it so an Orca terminal on it is available.
2. Make a marker so the new files can be found later. In an Orca terminal on authtest-computer:
   `touch /tmp/before-login`
3. **Human:** in that terminal run `orca auth login` once and finish the sign-in.
4. Find the file that holds the credential. List names and modes only, never contents:
   ```sh
   find / -xdev -newer /tmp/before-login -type f -not -path '/proc/*' -not -path '/sys/*' \
     -printf '%m %u %p\n' 2>/dev/null
   ```
   Also run `orca auth status` and note what it reports.
5. Try a tmpfs symlink. Move nothing by hand into a log or chat. With the path from step 4 as
   `$CRED`:
   ```sh
   mkdir -p /run/sdlc/auth && chmod 700 /run/sdlc/auth
   mv "$CRED" /run/sdlc/auth/credential
   ln -s /run/sdlc/auth/credential "$CRED"
   stat -f -c '%T' /run/sdlc/auth        # expect tmpfs
   ls -l "$CRED"                          # expect a symlink into /run/sdlc/auth
   orca auth status
   ```
   `/run/sdlc` is a tmpfs, so the credential is not in the container's writable layer.
6. Restart: `node bin/container-computer.mjs restart --name authtest-computer`. tmpfs is
   cleared by the restart.
7. In an Orca terminal on it run `orca auth status` again, and `ls -l "$CRED"`.

### How to read the result

| after restart                                              | meaning |
| ---------------------------------------------------------- | ------- |
| `orca auth status` signed out, dangling symlink, no error crash | tmpfs works as an ephemeral store; re-login needed after each restart |
| `orca auth status` crashes or rewrites the file in place   | Orca replaces the symlink on write; tmpfs symlink is not enough |
| still signed in                                            | the credential also lives somewhere durable; recheck step 4 |

Record the file path, its mode, and the three outcomes above. Do not record the credential.

## Tear down

```sh
node bin/container-computer.mjs destroy --name authtest-computer
```

then confirm nothing is left (`docker ps -a`, `docker volume ls`, and that
`~/.config/sdlc/computers/authtest-computer/` is gone). Sign out of the Orca account in the Orca
settings if the test account should not stay signed in elsewhere.
