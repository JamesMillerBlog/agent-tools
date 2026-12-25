import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// JAM-354: host git push guard. The suite exercises scripts/guard-git-push.sh
// end to end: contract behavior (REQ-GUARD-1..4), review fixes, and security
// regressions (newline injection, symlinked write targets, URL-scoped and
// worktree credential helpers, full foreign-hook skip, aliased self-chains,
// tampered hooks, env-var poisoning, orphaned shims, macOS/BSD realpath
// portability, included core.hooksPath/space paths, --check symlink parity).
const guard = fileURLToPath(new URL('../scripts/guard-git-push.sh', import.meta.url));

// A hard timeout keeps a regression that turns into an exec loop (a
// self-chained guard hook) from hanging the whole suite.
const sh = (command, args, options = {}) =>
  spawnSync(command, args, { encoding: 'utf8', timeout: 30000, ...options });
const git = (cwd, args, options = {}) => sh('git', args, { cwd, ...options });
const apply = (repo) => sh('bash', [guard, repo]);
const check = (repos) => sh('bash', [guard, '--check', ...repos]);
const push = (repo, env) => git(repo, ['push', '-q', 'origin', 'main'], { env });

// SDLC_IN_CONTAINER=0 forces host even inside a container, so these cases are
// valid in any environment (container or host), matching the contract note.
const baseEnv = { ...process.env };
delete baseEnv.SDLC_IN_CONTAINER;
const hostEnv = { ...baseEnv, SDLC_IN_CONTAINER: '0' };
const containerEnv = { ...baseEnv, SDLC_IN_CONTAINER: '1' };

const IDENTITY = ['-c', 'user.email=t@example.com', '-c', 'user.name=t'];
const GIT_DIR = (repo) => git(repo, ['rev-parse', '--absolute-git-dir']).stdout.trim();
const remoteHas = (remote, ref) => git(remote, ['rev-parse', '--verify', ref]).status === 0;

let scratch;

beforeEach(async () => {
  scratch = await mkdtemp(join(tmpdir(), 'guard-git-push-'));
});

afterEach(async () => {
  await rm(scratch, { recursive: true, force: true });
});

function makeRepo(name) {
  const remote = join(scratch, `${name}-remote.git`);
  const work = join(scratch, name);
  sh('git', ['init', '-q', '--bare', remote]);
  sh('git', ['clone', '-q', remote, work]);
  git(work, [...IDENTITY, 'commit', '-q', '--allow-empty', '-m', 'init']);
  git(work, ['branch', '-M', 'main']);
  return { remote, work };
}

describe('guard-git-push (JAM-354)', () => {
  it('ships scripts/guard-git-push.sh', () => {
    expect(existsSync(guard)).toBe(true);
  }, 30000);

  it('REQ-GUARD-1: after apply, a host push is refused with REFUSED and a container push succeeds', () => {
    const { remote, work } = makeRepo('plain');
    expect(apply(work).status).toBe(0);

    const host = push(work, hostEnv);
    expect(host.status).not.toBe(0);
    expect(host.stderr).toContain('REFUSED');
    expect(remoteHas(remote, 'refs/heads/main')).toBe(false);

    const container = push(work, containerEnv);
    expect(container.status).toBe(0);
    expect(remoteHas(remote, 'refs/heads/main')).toBe(true);
  }, 30000);

  it('REQ-GUARD-2: apply resets local credential.helper to a single empty entry, replacing existing values', () => {
    const { work } = makeRepo('creds');
    git(work, ['config', '--local', 'credential.helper', 'store']);
    git(work, ['config', '--local', '--add', 'credential.helper', 'cache']);

    expect(apply(work).status).toBe(0);

    const values = git(work, ['config', '--local', '--get-all', 'credential.helper']);
    expect(values.status).toBe(0);
    expect(values.stdout).toBe('\n');
  }, 30000);

  it('REQ-GUARD-2: --check exits 0 for guarded repos and non-zero with an open message for unguarded ones', () => {
    const guarded = makeRepo('guarded');
    const open = makeRepo('open');
    expect(apply(guarded.work).status).toBe(0);

    expect(check([guarded.work]).status).toBe(0);

    const result = check([open.work]);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('open');

    expect(check([guarded.work, open.work]).status).not.toBe(0);
  }, 30000);

  it('REQ-GUARD-3: a husky-style repo is guarded: host push refused before the repo hook runs, container push still runs it', async () => {
    const { work } = makeRepo('husky');
    const marker = join(scratch, 'husky-marker');
    const original = `#!/bin/sh\necho ran > "${marker}"\n`;
    await mkdir(join(work, '.husky/_'), { recursive: true });
    await writeFile(join(work, '.husky/_/pre-push'), original, { mode: 0o755 });
    git(work, ['config', 'core.hooksPath', '.husky/_']);

    expect(apply(work).status).toBe(0);

    const host = push(work, hostEnv);
    expect(host.status).not.toBe(0);
    expect(host.stderr).toContain('REFUSED');
    expect(existsSync(marker)).toBe(false);

    const container = push(work, containerEnv);
    expect(container.status).toBe(0);
    expect(existsSync(marker)).toBe(true);

    expect(await readFile(join(work, '.husky/_/pre-push'), 'utf8')).toBe(original);
    expect(check([work]).status).toBe(0);
  }, 30000);

  it("REQ-GUARD-3: the repo's own non-push hooks keep running after the guard chains core.hooksPath", async () => {
    const { work } = makeRepo('husky-other');
    const marker = join(scratch, 'commit-marker');
    await mkdir(join(work, '.husky/_'), { recursive: true });
    await writeFile(join(work, '.husky/_/pre-commit'), `#!/bin/sh\necho ran > "${marker}"\n`, {
      mode: 0o755,
    });
    git(work, ['config', 'core.hooksPath', '.husky/_']);

    expect(apply(work).status).toBe(0);
    expect(git(work, [...IDENTITY, 'commit', '-q', '--allow-empty', '-m', 'second']).status).toBe(
      0,
    );
    expect(existsSync(marker)).toBe(true);
  }, 30000);

  it('skips a repo with an existing foreign pre-push hook and leaves the hook untouched', async () => {
    const { work } = makeRepo('foreign');
    const hookPath = join(GIT_DIR(work), 'hooks', 'pre-push');
    const foreign = '#!/bin/sh\necho foreign\n';
    await writeFile(hookPath, foreign, { mode: 0o755 });

    const result = apply(work);
    expect(result.status).toBe(0);
    expect(result.stderr).toContain('skip');

    expect(await readFile(hookPath, 'utf8')).toBe(foreign);
    expect(check([work]).status).not.toBe(0);
  }, 30000);

  it('re-applying the guard is idempotent and never double-chains a husky repo', async () => {
    const { work } = makeRepo('idem');
    expect(apply(work).status).toBe(0);
    expect(apply(work).status).toBe(0);
    expect(push(work, hostEnv).status).not.toBe(0);
    expect(push(work, containerEnv).status).toBe(0);

    const husky = makeRepo('idem-husky');
    const marker = join(scratch, 'idem-husky-marker');
    await mkdir(join(husky.work, '.husky/_'), { recursive: true });
    await writeFile(join(husky.work, '.husky/_/pre-push'), `#!/bin/sh\necho ran > "${marker}"\n`, {
      mode: 0o755,
    });
    git(husky.work, ['config', 'core.hooksPath', '.husky/_']);
    expect(apply(husky.work).status).toBe(0);
    expect(apply(husky.work).status).toBe(0);

    const container = push(husky.work, containerEnv);
    expect(container.status).toBe(0);
    expect(existsSync(marker)).toBe(true);
  }, 30000);

  it('exits 2 on usage errors', () => {
    expect(sh('bash', [guard]).status).toBe(2);
    expect(sh('bash', [guard, '--check']).status).toBe(2);
    expect(sh('bash', [guard, '--wat', scratch]).status).toBe(2);
  }, 30000);

  it('apply is immune to an inherited GIT_DIR pointing at another repo', () => {
    const { work } = makeRepo('env-git-dir');
    const other = join(scratch, 'other-repo');
    sh('git', ['init', '-q', other]);

    const result = sh('bash', [guard, work], {
      env: { ...hostEnv, GIT_DIR: join(other, '.git') },
    });

    expect(result.status).toBe(0);
    expect(check([work]).status).toBe(0);
    expect(existsSync(join(other, '.git', 'hooks', 'pre-push'))).toBe(false);
  }, 30000);

  it('fails when the local config is locked instead of reporting guarded', async () => {
    const { work } = makeRepo('config-lock');
    await writeFile(join(GIT_DIR(work), 'config.lock'), '');

    const result = apply(work);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('credential.helper');
    expect(check([work]).status).not.toBe(0);
  }, 30000);

  it('expands a ~ core.hooksPath so the original hooks keep running', async () => {
    const { work } = makeRepo('tilde');
    const home = join(scratch, 'home');
    const marker = join(scratch, 'tilde-marker');
    await mkdir(join(home, 'hks'), { recursive: true });
    await writeFile(join(home, 'hks', 'pre-commit'), `#!/bin/sh\necho ran > "${marker}"\n`, {
      mode: 0o755,
    });
    git(work, ['config', 'core.hooksPath', '~/hks']);

    const result = sh('bash', [guard, work], {
      env: { ...hostEnv, HOME: home },
    });

    expect(result.status).toBe(0);
    expect(git(work, [...IDENTITY, 'commit', '-q', '--allow-empty', '-m', 'third']).status).toBe(0);
    expect(existsSync(marker)).toBe(true);
    expect(check([work]).status).toBe(0);
  }, 30000);

  it('refuses to chain the guard onto itself and reports a repair error', () => {
    const { work } = makeRepo('self-chain');
    git(work, ['config', 'core.hooksPath', '.git/sdlc-guard-hooks']);

    const result = apply(work);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('recoverable');
    expect(existsSync(join(GIT_DIR(work), 'sdlc-guard-hooks', 'pre-push'))).toBe(false);
    expect(check([work]).status).not.toBe(0);
  }, 30000);

  it('--check reports an original hook added after apply (missing shim)', async () => {
    const { work } = makeRepo('late-hook');
    await mkdir(join(work, '.husky/_'), { recursive: true });
    git(work, ['config', 'core.hooksPath', '.husky/_']);
    expect(apply(work).status).toBe(0);
    expect(check([work]).status).toBe(0);

    await writeFile(join(work, '.husky/_', 'post-merge'), '#!/bin/sh\n', {
      mode: 0o755,
    });

    const result = check([work]);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('shim');
    expect(apply(work).status).toBe(0);
    expect(check([work]).status).toBe(0);
  }, 30000);

  it('a shim is a no-op when the original hook is not executable', async () => {
    const { work } = makeRepo('disabled-hook');
    const marker = join(scratch, 'disabled-marker');
    await mkdir(join(work, '.husky/_'), { recursive: true });
    await writeFile(join(work, '.husky/_', 'pre-commit'), `#!/bin/sh\necho ran > "${marker}"\n`, {
      mode: 0o755,
    });
    git(work, ['config', 'core.hooksPath', '.husky/_']);
    expect(apply(work).status).toBe(0);
    sh('chmod', ['-x', join(work, '.husky/_', 'pre-commit')]);

    expect(git(work, [...IDENTITY, 'commit', '-q', '--allow-empty', '-m', 'third']).status).toBe(0);
    expect(existsSync(marker)).toBe(false);
  }, 30000);

  it('--check rejects a non-executable guard hook', () => {
    const { work } = makeRepo('noexec-guard');
    expect(apply(work).status).toBe(0);
    sh('chmod', ['-x', join(GIT_DIR(work), 'hooks', 'pre-push')]);

    const result = check([work]);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('executable');
  }, 30000);

  // --- security review round 2 (MUST 1..7) ---------------------------------

  it('rejects a core.hooksPath containing a newline instead of writing it into the guard hook', () => {
    const { work } = makeRepo('newline-inject');
    git(work, ['config', 'core.hooksPath', '.git/sdlc-guard-hooks\nexit 0']);

    const result = apply(work);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('control');
    expect(existsSync(join(GIT_DIR(work), 'sdlc-guard-hooks', 'pre-push'))).toBe(false);
  }, 30000);

  it('chains safely when the original hooks path contains spaces and shell metacharacters', async () => {
    const { work } = makeRepo('metachar-orig');
    const marker = join(scratch, 'metachar-marker');
    await mkdir(join(work, 'my hooks$1'), { recursive: true });
    await writeFile(join(work, 'my hooks$1', 'pre-push'), `#!/bin/sh\necho ran > "${marker}"\n`, {
      mode: 0o755,
    });
    git(work, ['config', 'core.hooksPath', 'my hooks$1']);

    expect(apply(work).status).toBe(0);

    const host = push(work, hostEnv);
    expect(host.status).not.toBe(0);
    expect(host.stderr).toContain('REFUSED');
    expect(existsSync(marker)).toBe(false);

    const container = push(work, containerEnv);
    expect(container.status).toBe(0);
    expect(existsSync(marker)).toBe(true);
    expect(check([work]).status).toBe(0);
  }, 30000);

  it('refuses to install when the hooks directory is a symlink out of the git dir', async () => {
    const { work } = makeRepo('symlink-hooks');
    const gitdir = GIT_DIR(work);
    const outside = join(scratch, 'symlink-outside');
    await mkdir(outside, { recursive: true });
    await rm(join(gitdir, 'hooks'), { recursive: true });
    await symlink(outside, join(gitdir, 'hooks'));

    const result = apply(work);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('symlink');
    expect(existsSync(join(outside, 'pre-push'))).toBe(false);
  }, 30000);

  it('refuses to write through a symlinked guard hooks dir or a symlinked pre-push hook', async () => {
    const a = makeRepo('symlink-guarddir');
    const outsideA = join(scratch, 'symlink-outside-a');
    await mkdir(outsideA, { recursive: true });
    await symlink(outsideA, join(GIT_DIR(a.work), 'sdlc-guard-hooks'));
    await mkdir(join(a.work, '.husky/_'), { recursive: true });
    git(a.work, ['config', 'core.hooksPath', '.husky/_']);
    const ra = apply(a.work);
    expect(ra.status).not.toBe(0);
    expect(ra.stderr).toContain('symlink');
    expect(existsSync(join(outsideA, 'pre-push'))).toBe(false);

    const b = makeRepo('symlink-hook');
    const outsideB = join(scratch, 'symlink-outside-b');
    await writeFile(outsideB, '#!/bin/sh\n', { mode: 0o755 });
    await symlink(outsideB, join(GIT_DIR(b.work), 'hooks', 'pre-push'));
    const rb = apply(b.work);
    expect(rb.status).not.toBe(0);
    expect(rb.stderr).toContain('symlink');
    expect(await readFile(outsideB, 'utf8')).toBe('#!/bin/sh\n');
  }, 30000);

  it('resets URL-scoped and worktree credential helpers, and --check fails while any non-empty helper remains', () => {
    const { work } = makeRepo('url-creds');
    git(work, ['config', '--local', 'credential.https://example.com.helper', 'store']);
    git(work, ['config', 'extensions.worktreeConfig', 'true']);
    git(work, ['config', '--worktree', 'credential.http://other.example.helper', 'cache']);

    expect(apply(work).status).toBe(0);
    expect(
      git(work, ['config', '--local', '--get-all', 'credential.https://example.com.helper']).status,
    ).not.toBe(0);
    expect(
      git(work, ['config', '--worktree', '--get-all', 'credential.http://other.example.helper'])
        .status,
    ).not.toBe(0);
    expect(check([work]).status).toBe(0);

    git(work, ['config', '--local', 'credential.https://example.com.helper', 'store']);
    const result = check([work]);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('credential');
  }, 30000);

  it('fully skips a repo with a foreign pre-push hook: its credential.helper is left untouched', async () => {
    const { work } = makeRepo('foreign-full-skip');
    git(work, ['config', '--local', 'credential.helper', 'store']);
    await writeFile(join(GIT_DIR(work), 'hooks', 'pre-push'), '#!/bin/sh\n', {
      mode: 0o755,
    });

    const result = apply(work);
    expect(result.status).toBe(0);
    expect(result.stderr).toContain('skip');
    expect(git(work, ['config', '--local', '--get-all', 'credential.helper']).stdout.trim()).toBe(
      'store',
    );
    expect(check([work]).status).not.toBe(0);
  }, 30000);

  it('canonicalises aliased core.hooksPath so a self-chain is refused instead of created', () => {
    const { work } = makeRepo('alias-self');
    git(work, ['config', 'core.hooksPath', './.git/sdlc-guard-hooks']);
    const r1 = apply(work);
    expect(r1.status).not.toBe(0);
    expect(r1.stderr).toContain('recoverable');
    expect(existsSync(join(GIT_DIR(work), 'sdlc-guard-hooks', 'pre-push'))).toBe(false);

    const abs = makeRepo('alias-abs');
    git(abs.work, ['config', 'core.hooksPath', join(abs.work, '.git', 'sdlc-guard-hooks')]);
    const r2 = apply(abs.work);
    expect(r2.status).not.toBe(0);
    expect(existsSync(join(GIT_DIR(abs.work), 'sdlc-guard-hooks', 'pre-push'))).toBe(false);
  }, 30000);

  it('recovers the original hooks when core.hooksPath is a non-canonical alias of the guard dir', async () => {
    const { work } = makeRepo('alias-recover');
    const marker = join(scratch, 'alias-recover-marker');
    await mkdir(join(work, '.husky/_'), { recursive: true });
    await writeFile(join(work, '.husky/_', 'pre-push'), `#!/bin/sh\necho ran > "${marker}"\n`, {
      mode: 0o755,
    });
    git(work, ['config', 'core.hooksPath', '.husky/_']);
    expect(apply(work).status).toBe(0);

    git(work, ['config', 'core.hooksPath', './.git/sdlc-guard-hooks']);
    expect(apply(work).status).toBe(0);
    expect(check([work]).status).toBe(0);

    const container = push(work, containerEnv);
    expect(container.status).toBe(0);
    expect(existsSync(marker)).toBe(true);
  }, 30000);

  it('--check rejects a gutted guard hook that keeps only the marker line', async () => {
    const { work } = makeRepo('gutted');
    expect(apply(work).status).toBe(0);
    const hookPath = join(GIT_DIR(work), 'hooks', 'pre-push');
    const lines = (await readFile(hookPath, 'utf8')).split('\n');
    await writeFile(hookPath, `${lines.slice(0, 2).join('\n')}\n`, { mode: 0o755 });

    const result = check([work]);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('modified');
  }, 30000);

  it('--check rejects a non-executable shim in the guard hooks dir', async () => {
    const { work } = makeRepo('noexec-shim');
    await mkdir(join(work, '.husky/_'), { recursive: true });
    await writeFile(join(work, '.husky/_', 'pre-commit'), '#!/bin/sh\n', {
      mode: 0o755,
    });
    git(work, ['config', 'core.hooksPath', '.husky/_']);
    expect(apply(work).status).toBe(0);
    sh('chmod', ['-x', join(GIT_DIR(work), 'sdlc-guard-hooks', 'pre-commit')]);

    const result = check([work]);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('executable');
  }, 30000);
  it('apply is immune to inherited GIT_COMMON_DIR and GIT_CONFIG_COUNT overrides', async () => {
    const { work } = makeRepo('env-common-dir');
    const other = join(scratch, 'other-common');
    sh('git', ['init', '-q', other]);
    await writeFile(join(other, '.git', 'config'), '[credential]\n\thelper = store\n');

    const result = sh('bash', [guard, work], {
      env: {
        ...hostEnv,
        GIT_COMMON_DIR: join(other, '.git'),
        GIT_CONFIG_COUNT: '1',
        GIT_CONFIG_KEY_0: 'core.hooksPath',
        GIT_CONFIG_VALUE_0: '.husky/_',
      },
    });

    expect(result.status).toBe(0);
    expect(check([work]).status).toBe(0);
    expect(git(other, ['config', '--local', '--get-all', 'credential.helper']).stdout.trim()).toBe(
      'store',
    );
  }, 30000);

  it('prunes orphaned shims from the guard hooks dir on re-apply', async () => {
    const { work } = makeRepo('prune-shims');
    await mkdir(join(work, '.husky/_'), { recursive: true });
    await writeFile(join(work, '.husky/_', 'pre-commit'), '#!/bin/sh\n', {
      mode: 0o755,
    });
    git(work, ['config', 'core.hooksPath', '.husky/_']);
    expect(apply(work).status).toBe(0);
    expect(existsSync(join(GIT_DIR(work), 'sdlc-guard-hooks', 'pre-commit'))).toBe(true);

    await rm(join(work, '.husky/_', 'pre-commit'));
    expect(apply(work).status).toBe(0);

    expect(existsSync(join(GIT_DIR(work), 'sdlc-guard-hooks', 'pre-commit'))).toBe(false);
    expect(check([work]).status).toBe(0);
  }, 30000);
  // --- security review round 3 (blind review: MUST 1..4, NICE 5) ----------

  it('refuses a repo whose active credential helper comes from an included config file, and --check reports it open', async () => {
    const { work } = makeRepo('include-helper');
    const gitdir = GIT_DIR(work);
    await writeFile(join(gitdir, 'extra-config'), '[credential]\n\thelper = store\n');
    const cfg = await readFile(join(gitdir, 'config'), 'utf8');
    await writeFile(join(gitdir, 'config'), `${cfg}[include]\n\tpath = extra-config\n`);

    const result = apply(work);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('included');
    expect(check([work]).status).not.toBe(0);
    expect(check([work]).stderr).toContain('included');
  }, 30000);

  it('writes the guard core.hooksPath to the worktree scope when a worktree-level hooksPath would shadow a local write', async () => {
    const { work } = makeRepo('wt-hooks');
    const evil = join(scratch, 'wt-evil-hooks');
    await mkdir(evil, { recursive: true });
    git(work, ['config', 'extensions.worktreeConfig', 'true']);
    git(work, ['config', '--worktree', 'core.hooksPath', evil]);

    const result = apply(work);
    expect(result.status).toBe(0);
    expect(git(work, ['config', '--worktree', '--get', 'core.hooksPath']).stdout.trim()).toBe(
      '.git/sdlc-guard-hooks',
    );

    const host = push(work, hostEnv);
    expect(host.status).not.toBe(0);
    expect(host.stderr).toContain('REFUSED');
    expect(check([work]).status).toBe(0);
  }, 30000);

  it('resets an unscoped worktree-level credential.helper on apply', () => {
    const { work } = makeRepo('wt-unscoped-creds');
    git(work, ['config', 'extensions.worktreeConfig', 'true']);
    git(work, ['config', '--worktree', 'credential.helper', 'store']);

    expect(apply(work).status).toBe(0);
    expect(
      git(work, ['config', '--worktree', '--get-all', 'credential.helper']).stdout.trim(),
    ).toBe('');
    expect(check([work]).status).toBe(0);
  }, 30000);

  it('refuses a symlinked .git/config and --check reports the repo open', async () => {
    const { work } = makeRepo('symlink-config');
    const gitdir = GIT_DIR(work);
    const outside = join(scratch, 'config-outside');
    const cfg = await readFile(join(gitdir, 'config'), 'utf8');
    await rm(join(gitdir, 'config'));
    await writeFile(outside, cfg);
    await symlink(outside, join(gitdir, 'config'));

    const result = apply(work);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('symlink');
    expect(await readFile(outside, 'utf8')).toBe(cfg);

    const c = check([work]);
    expect(c.status).not.toBe(0);
    expect(c.stderr).toContain('symlink');
  }, 30000);

  it('--check rejects a tampered orphaned shim left in the guard hooks dir', async () => {
    const { work } = makeRepo('tampered-orphan');
    await mkdir(join(work, '.husky/_'), { recursive: true });
    await writeFile(join(work, '.husky/_', 'pre-commit'), '#!/bin/sh\n', { mode: 0o755 });
    git(work, ['config', 'core.hooksPath', '.husky/_']);
    expect(apply(work).status).toBe(0);

    await rm(join(work, '.husky/_', 'pre-commit'));
    await writeFile(
      join(GIT_DIR(work), 'sdlc-guard-hooks', 'pre-commit'),
      '#!/bin/sh\necho tampered\n',
      { mode: 0o755 },
    );

    const result = check([work]);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('shim');
  }, 30000);

  // --- Neon blind review round 4 (MUST 1..3, NICE 1..2) -------------------

  it('works when realpath only supports macOS/BSD flags (no GNU -e or -m)', async () => {
    const fakeBin = join(scratch, 'bsd-bin');
    await mkdir(fakeBin, { recursive: true });
    await writeFile(
      join(fakeBin, 'realpath'),
      '#!/bin/sh\nfor a in "$@"; do case "$a" in -e|-m|-*) echo "realpath: illegal option -- $a" >&2; exit 1 ;; esac; done\necho "realpath should not be required" >&2\nexit 1\n',
      { mode: 0o755 },
    );
    const bsdEnv = { ...hostEnv, PATH: `${fakeBin}:${hostEnv.PATH || '/usr/bin:/bin'}` };

    const plain = makeRepo('bsd-plain');
    expect(sh('bash', [guard, plain.work], { env: bsdEnv }).status).toBe(0);
    expect(sh('bash', [guard, '--check', plain.work], { env: bsdEnv }).status).toBe(0);
    expect(push(plain.work, hostEnv).status).not.toBe(0);
    expect(push(plain.work, containerEnv).status).toBe(0);

    const husky = makeRepo('bsd-husky');
    const marker = join(scratch, 'bsd-husky-marker');
    await mkdir(join(husky.work, '.husky/_'), { recursive: true });
    await writeFile(join(husky.work, '.husky/_/pre-push'), `#!/bin/sh\necho ran > "${marker}"\n`, {
      mode: 0o755,
    });
    git(husky.work, ['config', 'core.hooksPath', '.husky/_']);
    expect(sh('bash', [guard, husky.work], { env: bsdEnv }).status).toBe(0);
    expect(sh('bash', [guard, '--check', husky.work], { env: bsdEnv }).status).toBe(0);
    expect(push(husky.work, hostEnv).status).not.toBe(0);
    expect(push(husky.work, containerEnv).status).toBe(0);
    expect(existsSync(marker)).toBe(true);
  }, 30000);

  it('refuses a repo whose core.hooksPath comes from an included config file, and --check reports it open', async () => {
    const { work } = makeRepo('include-hooks');
    const gitdir = GIT_DIR(work);
    const evilHooks = join(scratch, 'evil-included-hooks');
    await mkdir(evilHooks, { recursive: true });
    await writeFile(join(gitdir, 'extra-hooks'), `[core]\n\thooksPath = ${evilHooks}\n`);
    const cfg = await readFile(join(gitdir, 'config'), 'utf8');
    await writeFile(join(gitdir, 'config'), `${cfg}[include]\n\tpath = extra-hooks\n`);

    const result = apply(work);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('included');
    const chk = check([work]);
    expect(chk.status).not.toBe(0);
    expect(chk.stderr).toContain('included');
  }, 30000);

  it('refuses an included config file whose path contains a space, and --check reports it open', async () => {
    const { work } = makeRepo('include-space');
    const gitdir = GIT_DIR(work);
    await writeFile(join(gitdir, 'extra config'), '[credential]\n\thelper = store\n');
    const cfg = await readFile(join(gitdir, 'config'), 'utf8');
    await writeFile(join(gitdir, 'config'), `${cfg}[include]\n\tpath = extra config\n`);

    const result = apply(work);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('included');
    const chk = check([work]);
    expect(chk.status).not.toBe(0);
    expect(chk.stderr).toContain('included');
  }, 30000);

  it('--check reports open when .git is a symlink to another guarded repo', async () => {
    const real = makeRepo('symlink-dotgit-real');
    expect(apply(real.work).status).toBe(0);

    const fake = join(scratch, 'symlink-dotgit-fake');
    await mkdir(fake, { recursive: true });
    await symlink(join(real.work, '.git'), join(fake, '.git'));

    const chk = check([fake]);
    expect(chk.status).not.toBe(0);
    expect(chk.stderr).toContain('symlink');
  }, 30000);

  it('--check reports open when .git/hooks is a symlink to an external directory with a matching guard hook', async () => {
    const { work } = makeRepo('check-symlink-hooks');
    expect(apply(work).status).toBe(0);
    const gitdir = GIT_DIR(work);
    const body = await readFile(join(gitdir, 'hooks', 'pre-push'), 'utf8');

    const outside = join(scratch, 'check-outside-hooks');
    await mkdir(outside, { recursive: true });
    await writeFile(join(outside, 'pre-push'), body, { mode: 0o755 });
    await rm(join(gitdir, 'hooks'), { recursive: true });
    await symlink(outside, join(gitdir, 'hooks'));

    const chk = check([work]);
    expect(chk.status).not.toBe(0);
    expect(chk.stderr).toContain('symlink');
  }, 30000);

  it('--check reports open when a shim inside .git/sdlc-guard-hooks is a symlink', async () => {
    const { work } = makeRepo('check-symlink-shim');
    await mkdir(join(work, '.husky/_'), { recursive: true });
    await writeFile(join(work, '.husky/_', 'pre-commit'), '#!/bin/sh\n', { mode: 0o755 });
    git(work, ['config', 'core.hooksPath', '.husky/_']);
    expect(apply(work).status).toBe(0);

    const shimPath = join(GIT_DIR(work), 'sdlc-guard-hooks', 'pre-commit');
    const shimBody = await readFile(shimPath, 'utf8');
    const outsideShim = join(scratch, 'outside-shim');
    await writeFile(outsideShim, shimBody, { mode: 0o755 });
    await rm(shimPath);
    await symlink(outsideShim, shimPath);

    const chk = check([work]);
    expect(chk.status).not.toBe(0);
    expect(chk.stderr).toContain('symlink');
  }, 30000);

  it('--check rejects a trailing-slash self-chain recorded in sdlc:orig-hooks-path', async () => {
    const { work } = makeRepo('trailing-slash-self-chain');
    await mkdir(join(work, '.husky/_'), { recursive: true });
    git(work, ['config', 'core.hooksPath', '.husky/_']);
    expect(apply(work).status).toBe(0);

    const ghook = join(GIT_DIR(work), 'sdlc-guard-hooks', 'pre-push');
    const body = await readFile(ghook, 'utf8');
    await writeFile(
      ghook,
      body.replace('# sdlc:orig-hooks-path .husky/_', '# sdlc:orig-hooks-path .git/sdlc-guard-hooks/'),
      { mode: 0o755 },
    );

    const chk = check([work]);
    expect(chk.status).not.toBe(0);
    expect(chk.stderr).toContain('chains to itself');
  }, 30000);
});
