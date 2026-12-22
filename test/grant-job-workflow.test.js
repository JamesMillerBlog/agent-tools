import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { parseDocument } from 'yaml';
import { paginated, evaluatePasskeyGrant } from '../bin/grant-valid.mjs';
import { makeAuthenticator } from './fixtures/soft-authenticator.js';
import { encodeGrant } from '../src/lib/grant.js';

const root = resolve(import.meta.dirname, '..');
const bundle = join(root, 'patches/grant-job');
const read = path => readFileSync(path, 'utf8');
function yaml(path) {
  const doc = parseDocument(read(path), { uniqueKeys: true });
  expect(doc.errors, path).toEqual([]);
  return doc.toJS();
}
const image = `ghcr.io/jamesmillerblog/agent-tools/sdlc@${read(join(root, 'image.lock')).match(/^digest:\s*(sha256:[a-f0-9]{64})$/m)[1]}`;
const bumpPatch = read(join(root, 'patches/image-bump-7e17860/image-bump.patch'));
const bumpPinDigests = sign => [...new Set([...bumpPatch
  .matchAll(new RegExp(`^\\${sign}(?:\\s*image: 'ghcr\\.io\\/jamesmillerblog\\/agent-tools\\/sdlc@|digest: )(sha256:[a-f0-9]{64})'?$`, 'gm'))].map(m => m[1]))];
const previousBumpDigests = bumpPinDigests('-');
const pendingBumpDigests = bumpPinDigests('+');
const allowedFixtureImages = [...new Set([image, ...previousBumpDigests, ...pendingBumpDigests].map(d =>
  d.startsWith('ghcr.io/') ? d : `ghcr.io/jamesmillerblog/agent-tools/sdlc@${d}`))];
const workflows = (dir, suffix = '.yml') => Object.fromEntries(readdirSync(dir)
  .filter(file => file.endsWith(suffix)).map(file => [file.replace(/\.txt$/, ''), yaml(join(dir, file))]));
function candidate(repo) {
  const dir = join(bundle, 'base', repo, '.github/workflows');
  const base = repo === 'blog' ? workflows(dir, '.yml.txt') : workflows(join(root, '.github/workflows'));
  return { ...base, ...workflows(join(bundle, 'expected', repo, '.github/workflows'), '.yml.txt') };
}
const fixtures = Object.fromEntries(['agent-tools', 'blog'].map(repo => [repo, candidate(repo)]));
const file = repo => repo === 'agent-tools' ? 'self-gate.yml' : 'sdlc.yml';

// Evaluate only checked-in GitHub expressions with synthetic contexts; never PR content.
function expression(value, github) {
  return Function('github', 'startsWith', 'contains', `return (${value.replace(/^\$\{\{\s*|\s*\}\}$/g, '')});`)(github, (s, prefix) => s.startsWith(prefix), (s, text) => s.includes(text));
}
function context(repo, branch = 'feature', author = 'agent-sdlc-tools[bot]', fork = false) {
  const full = `JamesMillerBlog/${repo}`;
  return { repository: full, head_ref: branch, event: { pull_request: {
    draft: branch.startsWith('mergify/'), user: { login: author }, head: { repo: { full_name: fork ? 'outside/fork' : full } },
  } } };
}
const CONTRACT_GATE_WORKFLOW = 'contract-gate.yml';
const CONTRACT_GATE_TEMPLATE = join(root, 'patches/proofs-activation-v3/contract-gate.yml.txt');
const CONTRACT_GATE_LANDED = join(root, '.github/workflows/contract-gate.yml');
const CONTRACT_GATE_PERMISSIONS = {
  actions: 'read',
  contents: 'read',
  issues: 'read',
  'pull-requests': 'read',
};
const CONTRACT_GATE_PRT_TYPES = ['opened', 'synchronize', 'reopened', 'edited'];
const HEAD_REF_PATTERN = /github\.event\.pull_request\.head\b|pull_request\.head\b|\bhead\.(?:sha|ref|repo)\b|\bgithub\.head_ref\b|pull_request\s*\[\s*['"]head['"]\s*\]|fromJSON\s*\([^)]*(?:head|pull_request)/i;

function hasPullRequestTargetTrigger(workflow) {
  const on = workflow?.on;
  if (typeof on === 'string') return on === 'pull_request_target';
  if (Array.isArray(on)) return on.includes('pull_request_target');
  return Boolean(on && typeof on === 'object' && Object.hasOwn(on, 'pull_request_target'));
}

function collectStrings(value, out = []) {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) for (const item of value) collectStrings(item, out);
  else if (value && typeof value === 'object') for (const v of Object.values(value)) collectStrings(v, out);
  return out;
}

function assertContractGateSafety(workflow, label = CONTRACT_GATE_WORKFLOW) {
  expect(workflow?.on && typeof workflow.on === 'object' && !Array.isArray(workflow.on), `${label} on trigger`).toBe(true);
  expect(Object.keys(workflow.on), `${label} trigger keys`).toEqual(['pull_request_target']);
  expect(Object.keys(workflow.on.pull_request_target ?? {}), `${label} pull_request_target keys`).toEqual(['types']);
  expect(workflow.on.pull_request_target.types, `${label} pull_request_target types`).toEqual(CONTRACT_GATE_PRT_TYPES);

  expect(workflow.permissions, `${label} top-level permissions`).toEqual(CONTRACT_GATE_PERMISSIONS);

  const jobs = Object.entries(workflow.jobs ?? {});
  expect(jobs.length, `${label} must define jobs`).toBeGreaterThan(0);

  for (const field of [workflow.env, workflow.concurrency, workflow.defaults]) {
    for (const text of collectStrings(field)) {
      expect(text, `${label} top-level field must not reference PR head`).not.toMatch(HEAD_REF_PATTERN);
    }
  }

  for (const [jobId, job] of jobs) {
    expect(job.permissions, `${label} job ${jobId} must not declare permissions`).toBeUndefined();
    for (const field of [job.if, job.env, job.concurrency, job.outputs, job.defaults]) {
      for (const text of collectStrings(field)) {
        expect(text, `${label} job ${jobId} must not reference PR head`).not.toMatch(HEAD_REF_PATTERN);
      }
    }

    const steps = job.steps ?? [];
    expect(steps.length, `${label} job ${jobId} must define steps`).toBeGreaterThan(0);
    const first = steps[0];
    expect(first.uses, `${label} job ${jobId} first step must be base-ref check (not uses)`).toBeUndefined();
    expect(first.env?.BASE_REF, `${label} job ${jobId} first step BASE_REF`).toBe('${{ github.event.pull_request.base.ref }}');
    expect(first.env?.DEFAULT_BRANCH, `${label} job ${jobId} first step DEFAULT_BRANCH`).toBe('${{ github.event.repository.default_branch }}');
    expect(first.env?.BASE_SHA, `${label} job ${jobId} first step BASE_SHA`).toBe('${{ github.sha }}');
    expect(first.run ?? '', `${label} job ${jobId} first step run must guard base ref`).toContain('"$BASE_REF" != "$DEFAULT_BRANCH"');
    expect(first.run ?? '', `${label} job ${jobId} first step run must fail closed`).toContain('exit 1');

    for (const [idx, step] of steps.entries()) {
      const stepLabel = `${label} job ${jobId} step ${idx}`;
      if (String(step.uses ?? '').toLowerCase().startsWith('actions/checkout')) {
        expect(step.with?.ref, `${stepLabel} checkout ref`).toBe('${{ github.sha }}');
        expect(step.with?.['persist-credentials'], `${stepLabel} checkout persist-credentials`).toBe(false);
      }
      for (const field of [step.run, step.env, step.with, step.if]) {
        for (const text of collectStrings(field)) {
          expect(text, `${stepLabel} must not reference PR head`).not.toMatch(HEAD_REF_PATTERN);
        }
      }
    }
  }
}

function assertPullRequestTargetPolicy(repo, all) {
  for (const [name, workflow] of Object.entries(all)) {
    if (hasPullRequestTargetTrigger(workflow)) {
      expect(
        repo === 'agent-tools' && name === CONTRACT_GATE_WORKFLOW,
        `${repo} workflow ${name} must not use pull_request_target`,
      ).toBe(true);
      assertContractGateSafety(workflow, `${repo}:.github/workflows/${name}`);
    }
    for (const producer of Object.values(workflow.jobs ?? {})) {
      for (const step of producer.steps ?? []) expect(step.run ?? '').not.toMatch(/node bin\/grant-valid\.mjs/);
    }
  }
}

function assertContracts(repo, all, allowedImages = [image]) {
  const caller = all[file(repo)];
  const job = caller.jobs['grant-valid'];
  expect(Object.keys(caller.on)).toEqual(['pull_request']);
  expect(caller.on.pull_request.types).toEqual(['opened', 'synchronize', 'reopened', 'edited']);
  expect(job.name).toBe('sdlc / grant-valid');
  expect(job.if).toBeUndefined();
  expect(job.needs).toBeUndefined();
  expect(job['continue-on-error']).toBeUndefined();
  expect(allowedImages).toContain(job.container.image);
  expect(job.permissions).toEqual({ contents: 'read', packages: 'read', 'pull-requests': 'read' });
  expect(job.steps.every(step => !step.uses)).toBe(true);
  expect(job.steps[0].run).toContain("from '/opt/agent-tools/bin/grant-valid.mjs'");
  expect(job.steps[0].run).not.toMatch(/check-runs|checkPullRequest|npm |checkout/);
  const refresh = all['grant-valid.yml'];
  expect(Object.keys(refresh.on).sort()).toEqual(['issue_comment', 'schedule', 'workflow_dispatch', 'workflow_run']);
  expect(refresh.on.issue_comment.types).toEqual(['created', 'edited', 'deleted']);
  expect(refresh.on.workflow_run).toEqual({ workflows: ['sdlc'], types: ['completed'] });
  expect(refresh.on.schedule).toEqual([{ cron: '*/5 * * * *' }]);
  expect(refresh.permissions).toEqual({ contents: 'read', packages: 'read', 'pull-requests': 'read', actions: 'write' });
  expect(allowedImages).toContain(refresh.jobs.recheck.container.image);
  expect(refresh.jobs.recheck.if).toContain('run_attempt == 1');
  expect(refresh.jobs.recheck.steps.every(step => !step.uses)).toBe(true);
  expect(refresh.jobs.recheck.steps[0].run).not.toMatch(/check-runs|checkPullRequest|comment\.body|\$\{\{.*github\.event/);
  assertPullRequestTargetPolicy(repo, all);
  const required = repo === 'agent-tools'
    ? ['sdlc / gate', 'test', 'sdlc / grant-valid']
    : ['sdlc / gate', 'Dependency Audit', 'Secret Scan', 'sdlc / grant-valid'];
  for (const github of [context(repo), context(repo, 'release/1'), context(repo, 'release-please--main'),
    context(repo, 'mergify/merge-queue/main', 'mergify[bot]'), context(repo, 'release/forged', 'outsider', true)]) {
    const names = [];
    for (const workflow of Object.values(all)) {
      if (!Object.hasOwn(workflow.on ?? {}, 'pull_request')) continue;
      for (const [id, producer] of Object.entries(workflow.jobs)) {
        const possible = producer.uses?.includes('/gate.yml') || required.some(name => (producer.name ?? id).includes(name));
        if (!possible) continue;
        if (producer.if && !expression(producer.if, github)) continue;
        if (producer.uses?.includes('/gate.yml')) names.push(`${id} / gate`);
        else names.push(producer.name?.startsWith('${{') ? expression(producer.name, github) : producer.name ?? id);
      }
    }
    for (const name of required) expect(names.filter(item => item === name), `${repo} ${github.head_ref}: ${name}`).toHaveLength(1);
  }
}

describe.each(['agent-tools', 'blog'])('native grant job YAML (%s)', repo => {
  it('parses desired YAML, one producer per required name, immutable verifier, minimal permissions, exact triggers', () => {
    expect(previousBumpDigests).toHaveLength(1);
    expect(pendingBumpDigests).toHaveLength(1);
    assertContracts(repo, fixtures[repo], allowedFixtureImages);
    const fragment = parseDocument(`jobs:\n${read(join(bundle, 'grant-job.yml.fragment'))}`).toJS();
    expect(fixtures[repo][file(repo)].jobs['grant-valid']).toEqual(fragment.jobs['grant-valid']);
    expect(fixtures[repo]['grant-valid.yml']).toEqual(yaml(join(bundle, 'recheck.yml')));
  });
});

// No git-apply in these tests. Before admin landing, desired fixtures are tested above.
// After landing, automatically test live state; force this assertion during admin verification.
const nativeLanded = Boolean(yaml(join(root, '.github/workflows/self-gate.yml')).jobs['grant-valid']);
it.skipIf(!nativeLanded && process.env.SDLC_ASSERT_LANDED_GRANT_JOB !== '1')('landed agent-tools workflows satisfy the same contract', () => {
  assertContracts('agent-tools', workflows(join(root, '.github/workflows')));
});
const blogRoot = process.env.SDLC_BLOG_ROOT;
it.skipIf(!blogRoot)('landed blog workflows satisfy the same contract', () => {
  expect(existsSync(join(blogRoot, '.github/workflows/sdlc.yml'))).toBe(true);
  assertContracts('blog', workflows(join(blogRoot, '.github/workflows')));
});

describe('contract-gate pull_request_target safety policy', () => {
  it('validates patches/proofs-activation-v3/contract-gate.yml.txt template', () => {
    assertContractGateSafety(yaml(CONTRACT_GATE_TEMPLATE), 'patches/proofs-activation-v3/contract-gate.yml.txt');
  });

  it('validates landed .github/workflows/contract-gate.yml when present', () => {
    if (!existsSync(CONTRACT_GATE_LANDED)) return;
    assertContractGateSafety(yaml(CONTRACT_GATE_LANDED), '.github/workflows/contract-gate.yml');
  });

  it('rejects extra top-level permission, write-all, and job-level permissions', () => {
    const base = yaml(CONTRACT_GATE_TEMPLATE);
    const extraScope = structuredClone(base);
    extraScope.permissions['id-token'] = 'write';
    expect(() => assertContractGateSafety(extraScope, 'extra-scope')).toThrow();

    const writeAll = structuredClone(base);
    writeAll.permissions = 'write-all';
    expect(() => assertContractGateSafety(writeAll, 'write-all')).toThrow();

    const writeContents = structuredClone(base);
    writeContents.permissions.contents = 'write';
    expect(() => assertContractGateSafety(writeContents, 'write-contents')).toThrow();

    const jobPerm = structuredClone(base);
    jobPerm.jobs.classify.permissions = { contents: 'read' };
    expect(() => assertContractGateSafety(jobPerm, 'job-perm')).toThrow();
  });

  it('rejects actions/checkout without ref github.sha or with persist-credentials not false', () => {
    const base = yaml(CONTRACT_GATE_TEMPLATE);
    const noRef = structuredClone(base);
    delete noRef.jobs.classify.steps[1].with.ref;
    expect(() => assertContractGateSafety(noRef, 'no-ref')).toThrow();

    const wrongRef = structuredClone(base);
    wrongRef.jobs.classify.steps[1].with.ref = '${{ github.event.pull_request.base.sha }}';
    expect(() => assertContractGateSafety(wrongRef, 'wrong-ref')).toThrow();

    const persistCreds = structuredClone(base);
    persistCreds.jobs.classify.steps[1].with['persist-credentials'] = true;
    expect(() => assertContractGateSafety(persistCreds, 'persist-creds')).toThrow();
  });

  it('rejects pull_request.head references in run, env, with, if, and fromJSON', () => {
    const base = yaml(CONTRACT_GATE_TEMPLATE);
    const inRun = structuredClone(base);
    inRun.jobs.classify.steps[3].run += '\necho ${{ github.event.pull_request.head.sha }}';
    expect(() => assertContractGateSafety(inRun, 'head-in-run')).toThrow();

    const inEnv = structuredClone(base);
    inEnv.jobs.classify.steps[3].env.HEAD_REF = '${{ github.event.pull_request.head.ref }}';
    expect(() => assertContractGateSafety(inEnv, 'head-in-env')).toThrow();

    const inWith = structuredClone(base);
    inWith.jobs.classify.steps[1].with.repository = '${{ github.event.pull_request.head.repo.full_name }}';
    expect(() => assertContractGateSafety(inWith, 'head-in-with')).toThrow();

    const inIf = structuredClone(base);
    inIf.jobs.classify.steps[3].if = "github.event.pull_request.head.ref != 'x'";
    expect(() => assertContractGateSafety(inIf, 'head-in-if')).toThrow();

    const inFromJson = structuredClone(base);
    inFromJson.jobs.classify.steps[3].env.META = '${{ fromJSON(github.event.pull_request.head) }}';
    expect(() => assertContractGateSafety(inFromJson, 'head-in-fromJSON')).toThrow();
  });

  it('rejects jobs where the base-ref check step is not first', () => {
    const base = yaml(CONTRACT_GATE_TEMPLATE);
    const swapped = structuredClone(base);
    const [checkStep, checkoutStep] = swapped.jobs.classify.steps;
    swapped.jobs.classify.steps = [checkoutStep, checkStep, ...swapped.jobs.classify.steps.slice(2)];
    expect(() => assertContractGateSafety(swapped, 'check-not-first')).toThrow();
  });

  it('rejects unexpected triggers mixed with pull_request_target or altered types', () => {
    const base = yaml(CONTRACT_GATE_TEMPLATE);
    const withPr = structuredClone(base);
    withPr.on.pull_request = { types: ['opened'] };
    expect(() => assertContractGateSafety(withPr, 'mixed-pr')).toThrow();

    const withWorkflowRun = structuredClone(base);
    withWorkflowRun.on.workflow_run = { workflows: ['test'], types: ['completed'] };
    expect(() => assertContractGateSafety(withWorkflowRun, 'mixed-workflow-run')).toThrow();

    const alteredTypes = structuredClone(base);
    alteredTypes.on.pull_request_target.types = ['opened', 'synchronize'];
    expect(() => assertContractGateSafety(alteredTypes, 'altered-types')).toThrow();
  });

  it('forbids pull_request_target on every workflow except exact agent-tools contract-gate.yml', () => {
    const template = yaml(CONTRACT_GATE_TEMPLATE);
    expect(() => assertPullRequestTargetPolicy('agent-tools', { 'contract-gate.yml': template })).not.toThrow();
    expect(() => assertPullRequestTargetPolicy('blog', { 'contract-gate.yml': template })).toThrow();
    for (const forbidden of [
      'other.yml',
      'contract-gate-extra.yml',
      'my-contract-gate.yml',
      'Contract-Gate.yml',
      'contract-gate.yaml',
      'contract-gate.yml.txt',
      'patches/other/contract-gate.yml.txt',
    ]) {
      expect(() => assertPullRequestTargetPolicy('agent-tools', { [forbidden]: template }), forbidden).toThrow();
    }
  });
});

const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
const head = 'a'.repeat(40);
const pr = { number: 7, state: 'open', base: { ref: 'main' }, head: { sha: head } };
const auth = makeAuthenticator();
const grant = (sha = head, expired = false) => `<!-- ${encodeGrant(auth.assert({
  entries: [{ repo: 'JamesMillerBlog/agent-tools', pr: 7, sha }],
  exp: new Date(Date.now() + (expired ? -60_000 : 3600_000)).toISOString(),
}))} -->`;
function script(job) {
  const shell = job.steps[0].run;
  const js = shell.match(/<<'JS'\n([\s\S]*)\nJS\s*$/)[1];
  return js.replace(/import \{[\s\S]*?from ['"][^'"]+['"];?/g, '');
}
async function execute(job, event, kind, api, { credential = auth.credential } = {}) {
  const code = new AsyncFunction('process', 'readFileSync', 'githubClient', 'loadCredential', 'paginated', 'evaluatePasskeyGrant', 'MAX_COMMENT_PAGES', 'console', script(job));
  const env = { GITHUB_EVENT_PATH: 'synthetic.json', GITHUB_REPOSITORY: 'JamesMillerBlog/agent-tools', GITHUB_EVENT_NAME: kind, GITHUB_TOKEN: 'synthetic-token-not-a-secret' };
  const exit = new Error('synthetic exit');
  try {
    await code({ env, exit: () => { throw exit; } }, () => JSON.stringify(event), () => api,
      async () => ({ credential }), paginated, evaluatePasskeyGrant, 20, { log() {} });
  } catch (error) { if (error !== exit) throw error; }
}
function grantApi({ comments = [], current = pr, shared = false, fail = false } = {}) {
  const calls = [];
  let reads = 0;
  const api = async (path, method = 'GET') => {
    calls.push({ path, method });
    if (fail) throw new Error('API unavailable');
    if (path.endsWith('/pulls/7')) return reads++ === 0 ? pr : current;
    if (path.includes('/comments?')) return comments;
    if (path.includes('/pulls?')) return shared ? [pr, { ...pr, number: 8 }] : [pr];
    throw new Error(`Unexpected request ${path}`);
  };
  return { api, calls };
}
const native = fixtures['agent-tools']['self-gate.yml'].jobs['grant-valid'];
describe('native job glue uses existing verifier, live data, and no write API', () => {
  it('accepts hidden live passkey comment and uses only GET', async () => {
    const f = grantApi({ comments: [{ id: 1, body: grant() }] });
    await execute(native, { pull_request: pr }, 'pull_request', f.api);
    expect(f.calls.every(call => call.method === 'GET')).toBe(true);
    expect(f.calls.filter(call => call.path.endsWith('/pulls/7'))).toHaveLength(2);
  });
  it.each([
    ['missing', []], ['wrong head', [{ id: 1, body: grant('b'.repeat(40)) }]],
    ['expired', [{ id: 1, body: grant(head, true) }]],
  ])('fails closed for %s grant', async (_name, comments) => {
    await expect(execute(native, { pull_request: pr }, 'pull_request', grantApi({ comments }).api)).rejects.toThrow('No valid current-head passkey grant');
  });
  it('rejects stale original event head on rerun', async () => {
    await expect(execute(native, { pull_request: { ...pr, head: { sha: 'b'.repeat(40) } } }, 'pull_request', grantApi().api)).rejects.toThrow('Superseded');
  });
  it('rejects shared-head PR and head moving during validation', async () => {
    for (const options of [{ shared: true }, { current: { ...pr, head: { sha: 'b'.repeat(40) } } }]) {
      await expect(execute(native, { pull_request: pr }, 'pull_request', grantApi({ comments: [{ id: 1, body: grant() }], ...options }).api)).rejects.toThrow(/Ambiguous|changed/);
    }
  });
  it('reopened event on unchanged head accepts the existing signed grant', async () => {
    const f = grantApi({ comments: [{ id: 1, body: grant() }] });
    await execute(native, { action: 'reopened', pull_request: pr }, 'pull_request', f.api);
    expect(f.calls.every(call => call.method === 'GET')).toBe(true);
  });
  it('live-PR gate step accepts reopened event when live and event heads match', async () => {
    const gate = yaml(join(root, '.github/workflows/gate.yml')).jobs.gate;
    const step = gate.steps.find(step => step.name.startsWith('Read the live pull request'));
    const code = step.run.match(/<<'JS'\n([\s\S]*)\nJS\s*$/)[1].replace(/^import .*;\n/gm, '');
    const run = new AsyncFunction('process', 'readFileSync', 'writeFileSync', 'fetch', 'console', code);
    const event = { action: 'reopened', pull_request: pr };
    let written;
    await run({ env: { GITHUB_EVENT_PATH: 'event.json', GITHUB_REPOSITORY: 'JamesMillerBlog/agent-tools', LIVE_EVENT_OUT: 'live.json' }, exit: () => { throw new Error('Gate called reopened head superseded'); } },
      () => JSON.stringify(event), (_path, text) => { written = JSON.parse(text); },
      async () => ({ ok: true, json: async () => pr }), { error() {} });
    expect(written).toEqual(event);
  });
  it('rejects missing trusted credential and API errors', async () => {
    await expect(execute(native, { pull_request: pr }, 'pull_request', grantApi().api, { credential: null })).rejects.toThrow('credential unavailable');
    await expect(execute(native, { pull_request: pr }, 'pull_request', grantApi({ fail: true }).api)).rejects.toThrow('API unavailable');
  });
});
const recheck = fixtures['agent-tools']['grant-valid.yml'].jobs.recheck;
function recheckApi({ status = 'completed', conclusion = 'failure', jobs, changed = false, moreOpen = false } = {}) {
  const calls = [];
  const api = async (path, method = 'GET') => {
    calls.push({ path, method });
    if (method === 'POST') return null;
    if (path.endsWith('/pulls/7')) return changed ? { ...pr, head: { sha: 'b'.repeat(40) } } : pr;
    if (path.includes('/pulls?')) return moreOpen ? [pr, { ...pr, number: 8, head: { sha: 'c'.repeat(40) } }] : [pr];
    if (path.includes('/workflows/self-gate.yml/runs?')) return { workflow_runs: [
      { id: 100, event: 'pull_request', head_sha: 'b'.repeat(40), path: '.github/workflows/self-gate.yml', status, pull_requests: [{ number: 7 }] },
      { id: 42, event: 'pull_request', head_sha: head, path: '.github/workflows/self-gate.yml', status, pull_requests: [{ number: 7 }] },
    ] };
    if (path.includes('/runs/42/jobs?')) return { jobs: jobs ?? [{ id: 99, name: 'sdlc / grant-valid', status: 'completed', conclusion }, { id: 98, name: 'sdlc / gate', status: 'completed' }] };
    throw new Error(`Unexpected request ${path}`);
  };
  return { api, calls };
}
describe('trusted job rerun glue', () => {
  it.each(['schedule', 'workflow_dispatch', 'workflow_run', 'issue_comment'])('%s reruns exact native job only, never checks or gate', async kind => {
    const f = recheckApi();
    await execute(recheck, { workflow_run: { run_attempt: 1 }, issue: { number: 7, pull_request: {} } }, kind, f.api);
    expect(f.calls.filter(call => call.method !== 'GET')).toEqual([{ path: '/repos/JamesMillerBlog/agent-tools/actions/jobs/99/rerun', method: 'POST' }]);
  });
  it.each(['schedule', 'workflow_dispatch', 'workflow_run', 'issue_comment'])('%s never requeues a successful grant, even after another grant comment', async kind => {
    const f = recheckApi({ conclusion: 'success' });
    await execute(recheck, { workflow_run: { run_attempt: 1 }, issue: { number: 7, pull_request: {} } }, kind, f.api);
    expect(f.calls.every(call => call.method === 'GET')).toBe(true);
  });
  it.each(['failure', 'cancelled'])('schedule retries a %s grant job', async conclusion => {
    const f = recheckApi({ conclusion });
    await execute(recheck, {}, 'schedule', f.api);
    expect(f.calls.filter(call => call.method === 'POST')).toHaveLength(1);
  });
  it('a grant comment reruns that PR once without enumerating other open PRs', async () => {
    const f = recheckApi({ moreOpen: true });
    const event = { issue: { number: 7, pull_request: {} }, comment: { body: '<!-- sdlc-grant-v2 synthetic -->' } };
    expect(expression(recheck.if, { event_name: 'issue_comment', event })).toBe(true);
    await execute(recheck, event, 'issue_comment', f.api);
    expect(f.calls.some(call => call.path.includes('/pulls?'))).toBe(false);
    expect(f.calls.filter(call => call.method === 'POST')).toEqual([{ path: '/repos/JamesMillerBlog/agent-tools/actions/jobs/99/rerun', method: 'POST' }]);
    expect(expression(recheck.if, { event_name: 'issue_comment', event: { ...event, comment: { body: 'ordinary comment' } } })).toBe(false);
  });
  it('ignores rerun completion and non-PR comments (no feedback loop)', async () => {
    for (const [event, kind] of [[{ workflow_run: { run_attempt: 2 } }, 'workflow_run'], [{ issue: { number: 7 } }, 'issue_comment']]) {
      const f = recheckApi();
      await execute(recheck, event, kind, f.api);
      expect(f.calls).toEqual([]);
    }
  });
  it('does not cancel running run or rerun outdated head', async () => {
    for (const options of [{ status: 'in_progress' }, { changed: true }]) {
      const f = recheckApi(options);
      await execute(recheck, {}, 'schedule', f.api);
      expect(f.calls.every(call => call.method === 'GET')).toBe(true);
    }
  });
  it('skips legacy PR run with no native job, without publishing anything', async () => {
    const f = recheckApi({ jobs: [] });
    await execute(recheck, {}, 'schedule', f.api);
    expect(f.calls.every(call => call.method === 'GET')).toBe(true);
  });
  it('fails closed for duplicate native jobs', async () => {
    const jobs = [{ id: 1, name: 'sdlc / grant-valid' }, { id: 2, name: 'sdlc / grant-valid' }];
    await expect(execute(recheck, {}, 'schedule', recheckApi({ jobs }).api)).rejects.toThrow('exactly one native grant job');
  });
});
