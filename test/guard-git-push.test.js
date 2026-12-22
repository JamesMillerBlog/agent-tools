import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// JAM-354: host git push guard. Failing-first: every case below exercises
// scripts/guard-git-push.sh, which does not exist yet on main.
const guard = fileURLToPath(new URL('../scripts/guard-git-push.sh', import.meta.url));

const sh = (command, args, options = {}) =>
  spawnSync(command, args, { encoding: 'utf8', ...options });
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
});
