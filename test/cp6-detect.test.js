import { describe, expect, it } from 'vitest';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { cp6Detect, parseArgs } from '../scripts/cp6-detect.mjs';

// Fixtures modeled on real `orca worktree ps --json` and
// `orca orchestration worker-list --json` output (shapes observed live).

function agent(overrides = {}) {
  return {
    paneKey: 'p1:instance',
    address: 'term_abc123',
    orcaSessionId: 'sess1',
    parentPaneKey: 'peer:peerconv_parent',
    state: 'working',
    agentType: 'pi',
    ...overrides,
  };
}

function worktree(overrides = {}) {
  return {
    workspaceKind: 'git',
    worktreeId: 'r1::/home/agent/orca/workspaces/agent-tools/feat-x',
    repoId: 'r1',
    hostId: 'local',
    repo: 'agent-tools',
    path: '/home/agent/orca/workspaces/agent-tools/feat-x',
    branch: 'refs/heads/feat-x',
    isMainWorktree: false,
    defaultBranch: false,
    environment: { id: 'local', name: 'local' },
    botOwner: null,
    agents: [agent()],
    ...overrides,
  };
}

function workersList(workers) {
  return { ok: true, result: { workers, scope: { source: 'all' } } };
}

function worker(overrides = {}) {
  return {
    dispatchId: 'ctx_violation1',
    taskId: 'task_1',
    state: 'ready',
    outcome: 'in_progress',
    liveness: 'live',
    agent: 'pi',
    terminal: 'term_abc123',
    terminalState: 'active',
    workspace: 'r1::/home/agent/orca/workspaces/agent-tools/feat-x',
    host: 'local',
    coordinatedFrom: "James's MacBook Air",
    ...overrides,
  };
}

function psResult(worktrees) {
  return {
    id: 'ps1',
    ok: true,
    result: {
      worktrees,
      hostScope: { hostIds: ['local'], omittedHostIds: [] },
      totalCount: worktrees.length,
      truncated: false,
      installationId: 'inst1',
    },
  };
}

/** Stub orca CLI runner: serves canned JSON per command, records every call. */
function makeRunner({ ps, workers = workersList([worker()]), stopOk = true, psError = false, psGarbage = false, workersError = false }) {
  const calls = [];
  const runner = async args => {
    calls.push(args);
    if (args[0] === 'worktree') {
      if (psError) return { code: 1, stdout: '', stderr: 'orca: worktree ps failed' };
      if (psGarbage) return { code: 0, stdout: 'not-json{', stderr: '' };
      return { code: 0, stdout: JSON.stringify(psResult(ps)), stderr: '' };
    }
    if (args[0] === 'orchestration' && args[1] === 'worker-list') {
      if (workersError) return { code: 1, stdout: '', stderr: 'orca: worker-list failed' };
      return { code: 0, stdout: JSON.stringify(workers), stderr: '' };
    }
    if (args[0] === 'orchestration' && args[1] === 'worker-stop') return { code: stopOk ? 0 : 1, stdout: stopOk ? '{"ok":true}' : '', stderr: stopOk ? '' : 'orca: stop_unknown' };
    return { code: 1, stdout: '', stderr: `orca: unexpected command ${args.join(' ')}` };
  };
  runner.calls = calls;
  return runner;
}

describe('cp6-detect: classification', () => {
  it('exit 10 + JSON report for a host worker in a repo child workspace', async () => {
    const runner = makeRunner({ ps: [worktree()] });
    const result = await cp6Detect({ runner });
    expect(result.code).toBe(10);
    const report = JSON.parse(result.stdout);
    expect(report.violations).toHaveLength(1);
    const v = report.violations[0];
    expect(v.workspace).toBe('/home/agent/orca/workspaces/agent-tools/feat-x');
    expect(v.agent).toBe('term_abc123');
    expect(v.dispatchId).toBe('ctx_violation1');
    expect(report.lines).toHaveLength(1);
    expect(report.lines[0]).toContain('term_abc123');
    expect(report.lines[0]).toContain('ctx_violation1');
  });

  it('exit 0, silent, when the same worker runs on the sdlc-computer container', async () => {
    const runner = makeRunner({
      ps: [worktree({ environment: { id: 'env9', name: 'sdlc-computer' }, hostId: 'env9', path: '/work/agent-tools', worktreeId: 'r1::/work/agent-tools', botOwner: { botId: 'b1' } })],
    });
    const result = await cp6Detect({ runner });
    expect(result.code).toBe(0);
    expect(result.stdout).toBe('');
    expect(result.stderr).toBe('');
  });

  it('exit 0 for a worker on any environment whose name starts with sdlc-', async () => {
    const runner = makeRunner({ ps: [worktree({ environment: { id: 'env8', name: 'sdlc-t2' }, hostId: 'env8' })] });
    const result = await cp6Detect({ runner });
    expect(result.code).toBe(0);
    expect(result.stdout).toBe('');
  });

  it('bot home folder workspace is not a violation', async () => {
    const runner = makeRunner({
      ps: [worktree({
        workspaceKind: 'folder',
        repo: null,
        path: '/Users/james/orca-bots/30f54baf/home',
        worktreeId: 'folder:8aa6423a',
        agents: [agent({ address: 'term_bot1' })],
      })],
    });
    const result = await cp6Detect({ runner });
    expect(result.code).toBe(0);
    expect(result.stdout).toBe('');
  });

  it('non-repo folder workspace is not a violation', async () => {
    const runner = makeRunner({
      ps: [worktree({ workspaceKind: 'folder', repo: null, path: '/tmp/notes', worktreeId: 'folder:abc' })],
    });
    const result = await cp6Detect({ runner });
    expect(result.code).toBe(0);
    expect(result.stdout).toBe('');
  });

  it('repo main worktree on host is not a violation (only child workspaces are)', async () => {
    const runner = makeRunner({ ps: [worktree({ isMainWorktree: true, defaultBranch: true, path: '/work/agent-tools' })] });
    const result = await cp6Detect({ runner });
    expect(result.code).toBe(0);
    expect(result.stdout).toBe('');
  });

  it('repo child workspace with no agents is not a violation', async () => {
    const runner = makeRunner({ ps: [worktree({ agents: [] })] });
    const result = await cp6Detect({ runner });
    expect(result.code).toBe(0);
    expect(result.stdout).toBe('');
  });

  it('allowlisted workspace is not a violation', async () => {
    const runner = makeRunner({ ps: [worktree()] });
    const result = await cp6Detect({ runner, allow: ['/home/agent/orca/workspaces/agent-tools/feat-x'] });
    expect(result.code).toBe(0);
    expect(result.stdout).toBe('');
  });

  it('violation with no matching dispatch still reports exit 10 with null dispatchId', async () => {
    const runner = makeRunner({ ps: [worktree()], workers: workersList([]) });
    const result = await cp6Detect({ runner });
    expect(result.code).toBe(10);
    const report = JSON.parse(result.stdout);
    expect(report.violations[0].dispatchId).toBeNull();
  });
});

describe('cp6-detect: --ignore-done', () => {
  it('parses the opt-in flag and leaves it disabled by default', () => {
    expect(parseArgs([]).ignoreDone).toBe(false);
    expect(parseArgs(['--ignore-done', '--enforce']).ignoreDone).toBe(true);
    expect(parseArgs(['--ignore-done']).error).toBeUndefined();
  });

  it('done-only violations exit 0 silently and expose the ignored count to callers', async () => {
    const runner = makeRunner({ ps: [worktree({ agents: [agent({ state: 'done' }), agent({ address: 'term_done2', state: 'done' })] })] });
    const result = await cp6Detect({ runner, ignoreDone: true });
    expect(result).toEqual({ code: 0, stdout: '', stderr: '', ignoredDone: 2 });
  });

  it('mixed states report only non-done violations with a numeric ignoredDone count', async () => {
    const runner = makeRunner({ ps: [worktree({ agents: [agent({ state: 'done' }), agent({ address: 'term_live', state: 'working' })] })] });
    const result = await cp6Detect({ runner, ignoreDone: true });
    expect(result.code).toBe(10);
    const report = JSON.parse(result.stdout);
    expect(report.ignoredDone).toBe(1);
    expect(report.violations.map(v => v.agent)).toEqual(['term_live']);
    expect(report.lines).toHaveLength(1);
    expect(report.lines[0]).toContain('term_live');
  });

  it('without the flag, done remains a violation and the JSON shape stays unchanged', async () => {
    const runner = makeRunner({ ps: [worktree({ agents: [agent({ state: 'done' })] })] });
    const result = await cp6Detect({ runner });
    expect(result.code).toBe(10);
    const report = JSON.parse(result.stdout);
    expect(report.violations[0].state).toBe('done');
    expect(report).not.toHaveProperty('ignoredDone');
    expect(result).not.toHaveProperty('ignoredDone');
  });

  it.each(['unknown', 'DONE', 'done ', '', null])('does not ignore unrecognized state %j', async state => {
    const runner = makeRunner({ ps: [worktree({ agents: [agent({ state })] })] });
    const result = await cp6Detect({ runner, ignoreDone: true });
    expect(result.code).toBe(10);
    const report = JSON.parse(result.stdout);
    expect(report.ignoredDone).toBe(0);
    expect(report.violations).toHaveLength(1);
  });

  it('--enforce never stops an ignored done entry, even alongside live violations', async () => {
    const runner = makeRunner({
      ps: [worktree({ agents: [agent({ state: 'done' }), agent({ address: 'term_live' })] })],
      workers: workersList([worker(), worker({ terminal: 'term_live', dispatchId: 'ctx_live' })]),
    });
    const result = await cp6Detect({ runner, enforce: true, ignoreDone: true });
    expect(result.code).toBe(10);
    expect(runner.calls.filter(c => c[1] === 'worker-stop')).toEqual([
      ['orchestration', 'worker-stop', '--dispatch', 'ctx_live', '--json'],
    ]);
    const report = JSON.parse(result.stdout);
    expect(report.ignoredDone).toBe(1);
    expect(report.violations[0].stop).toBe('stopped');
  });

  it('counts only otherwise-violating done entries and never stops them', async () => {
    const runner = makeRunner({ ps: [
      worktree({ agents: [agent({ state: 'done' })] }),
      worktree({ isMainWorktree: true, agents: [agent({ state: 'done' })] }),
      worktree({ environment: { name: 'sdlc-computer' }, agents: [agent({ state: 'done' })] }),
      worktree({ path: '/allowed', agents: [agent({ state: 'done' })] }),
    ] });
    const result = await cp6Detect({ runner, enforce: true, ignoreDone: true, allow: ['/allowed'] });
    expect(result).toEqual({ code: 0, stdout: '', stderr: '', ignoredDone: 1 });
    expect(runner.calls.some(c => c[1] === 'worker-stop')).toBe(false);
  });

  it.each(['psError', 'psGarbage', 'workersError'])('preserves exit 2 for %s even with done-only entries', async failure => {
    const runner = makeRunner({ ps: [worktree({ agents: [agent({ state: 'done' })] })], [failure]: true });
    const result = await cp6Detect({ runner, ignoreDone: true });
    expect(result.code).toBe(2);
    expect(result.stdout).toBe('');
    expect(result.stderr).not.toBe('');
  });
});

describe('cp6-detect: enforcement', () => {
  it('dry-run by default: never calls worker-stop', async () => {
    const runner = makeRunner({ ps: [worktree()] });
    await cp6Detect({ runner });
    expect(runner.calls.some(c => c[1] === 'worker-stop')).toBe(false);
  });

  it('--enforce calls worker-stop with the right dispatch id, only for violations', async () => {
    const runner = makeRunner({
      ps: [
        worktree({ worktreeId: 'r1::/host/feat-x', path: '/host/feat-x', agents: [agent({ address: 'term_bad1' })] }),
        worktree({ worktreeId: 'r2::/ok', path: '/ok', environment: { id: 'e', name: 'sdlc-computer' }, hostId: 'e', agents: [agent({ address: 'term_ok1' })] }),
      ],
      workers: workersList([
        worker({ dispatchId: 'ctx_bad1', terminal: 'term_bad1', workspace: 'r1::/host/feat-x' }),
        worker({ dispatchId: 'ctx_ok1', terminal: 'term_ok1', workspace: 'r2::/ok' }),
      ]),
    });
    const result = await cp6Detect({ runner, enforce: true });
    expect(result.code).toBe(10);
    const stops = runner.calls.filter(c => c[1] === 'worker-stop');
    expect(stops).toHaveLength(1);
    expect(stops[0]).toEqual(['orchestration', 'worker-stop', '--dispatch', 'ctx_bad1', '--json']);
    const report = JSON.parse(result.stdout);
    expect(report.violations).toHaveLength(1);
    expect(report.violations[0].dispatchId).toBe('ctx_bad1');
    expect(report.violations[0].stop).toBe('stopped');
  });

  it('--enforce does not stop when no dispatch id is known', async () => {
    const runner = makeRunner({ ps: [worktree()], workers: workersList([]) });
    const result = await cp6Detect({ runner, enforce: true });
    expect(result.code).toBe(10);
    expect(runner.calls.some(c => c[1] === 'worker-stop')).toBe(false);
    const report = JSON.parse(result.stdout);
    expect(report.violations[0].stop).toBe('no-dispatch-id');
  });

  it('--enforce reports a failed worker-stop but still exits 10', async () => {
    const runner = makeRunner({ ps: [worktree()], stopOk: false });
    const result = await cp6Detect({ runner, enforce: true });
    expect(result.code).toBe(10);
    const report = JSON.parse(result.stdout);
    expect(report.violations[0].stop).toBe('stop-failed');
  });
});

describe('cp6-detect: fail closed', () => {
  it('exit 2 when the worktree ps CLI errors', async () => {
    const runner = makeRunner({ ps: [], psError: true });
    const result = await cp6Detect({ runner });
    expect(result.code).toBe(2);
    expect(result.stderr).toContain('worktree ps');
    expect(result.stdout).toBe('');
  });

  it('exit 2 when worktree ps emits unparsable JSON', async () => {
    const runner = makeRunner({ ps: [], psGarbage: true });
    const result = await cp6Detect({ runner });
    expect(result.code).toBe(2);
    expect(result.stdout).toBe('');
  });

  it('exit 2 when worker-list errors', async () => {
    const runner = makeRunner({ ps: [worktree()], workersError: true });
    const result = await cp6Detect({ runner });
    expect(result.code).toBe(2);
    expect(result.stdout).toBe('');
  });
});

describe('cp6-detect: no model, no network', () => {
  it('imports only node builtins and no model SDK', async () => {
    const source = await readFile(fileURLToPath(new URL('../scripts/cp6-detect.mjs', import.meta.url)), 'utf8');
    const imports = [...source.matchAll(/from\s+['"]([^'"]+)['"]/g)].map(m => m[1]);
    for (const specifier of imports) expect(specifier.startsWith('node:')).toBe(true);
    for (const banned of ['openai', 'anthropic', '@ai-sdk', 'ai-sdk', 'ollama', 'model']) {
      expect(imports.join(' ')).not.toContain(banned);
    }
  });

  it('source contains no network call', async () => {
    const source = await readFile(fileURLToPath(new URL('../scripts/cp6-detect.mjs', import.meta.url)), 'utf8');
    for (const banned of ['fetch(', 'node:http', 'node:https', 'node:net', 'node:dns', 'node:tls', 'XMLHttpRequest', 'WebSocket', 'undici']) {
      expect(source).not.toContain(banned);
    }
    // The only subprocess is the orca CLI itself.
    const spawns = [...source.matchAll(/spawn\(/g)].length;
    expect(spawns).toBeLessThanOrEqual(1);
  });
});
