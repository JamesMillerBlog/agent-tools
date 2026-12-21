// @ts-check
import { mkdtemp, mkdir, readdir, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { APP_LOGIN, createAttestation, generateKeyPair, issueCert } from '../src/lib/attest.js'

// Trust anchor is baked into the image in production; tests inject their own CA.
const ca = generateKeyPair()
const container = generateKeyPair()
vi.mock('../src/lib/attest.js', async importOriginal => ({ ...await importOriginal(), loadAnchor: async () => ca.publicB64 }))
/** @param {string} head @param {{ca?: {privatePem: string}, now?: number, repo?: string}} [options] */
function attest(head, options = {}) {
  const cert = issueCert({ caPem: (options.ca ?? ca).privatePem, repo: options.repo ?? 'owner/repo', cid: 'd'.repeat(64), pub: container.publicB64, now: options.now ?? Date.now() })
  return createAttestation({ keyPem: container.privatePem, cert, repo: options.repo ?? 'owner/repo', head })
}
/** Event fields the gate trusts, defaulting to a valid container-made App PR.
 * @param {any} base @param {Record<string, unknown>} [extra] */
function prEvent(base, extra = {}) {
  const body = `<!-- sdlc:pr v1 -->\n${attest(base.head.sha)}\n<!-- /sdlc:pr -->\n\n${goodSections}`
  return JSON.stringify({ pull_request: { ...base, body, user: { login: APP_LOGIN }, updated_at: new Date().toISOString(), base: { ...base.base, repo: { full_name: 'owner/repo' } }, ...extra } })
}
import { runCli } from '../src/cli.js'
import { parseProtectedPaths, renderSummary } from '../src/commands/ci.js'
import { goodBody, goodSections, RISKS, SUMMARY, sectionArgs } from './fixtures/pr-body.js'

/** @type {string} */
let cwd
/** @type {NodeJS.ProcessEnv} */
let env
/** @type {any} */
let eventBase
const DEFAULT_LIST = '# locked later in S2\nweb/e2e/**\n.github/workflows/**\n.sdlc/**\n'
const git = (/** @type {string[]} */ ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], { cwd, encoding: 'utf8' }).trim()

/**
 * Fresh real history: base commit holds the trusted protected-paths list (null = absent),
 * head commit applies `change` (path -> content). The checkout copy of the list stays
 * whatever the head commit leaves, so tests can prove the gate trusts the base copy.
 * @param {string | null} list @param {Record<string, string>} [change]
 */
async function buildHistory(list, change = { 'b.txt': 'b\n' }) {
  for (const entry of await readdir(cwd)) if (!['event.json', 'summary.md'].includes(entry)) await rm(join(cwd, entry), { recursive: true, force: true })
  git('init', '-q')
  await writeFile(join(cwd, '.git/info/exclude'), 'event.json\nsummary.md\n')
  await writeFile(join(cwd, 'a.txt'), 'a\n')
  if (list !== null) {
    await mkdir(join(cwd, '.sdlc'))
    await writeFile(join(cwd, '.sdlc/protected-paths'), list)
  }
  git('add', '-A'); git('commit', '-qm', 'base')
  const base = git('rev-parse', 'HEAD')
  for (const [path, content] of Object.entries(change)) {
    await mkdir(join(cwd, path, '..'), { recursive: true })
    await writeFile(join(cwd, path), content)
  }
  git('add', '-A'); git('commit', '-qm', 'feat: change')
  eventBase = { title: 'feat: change', base: { sha: base }, head: { sha: git('rev-parse', 'HEAD') } }
  await writeFile(env.GITHUB_EVENT_PATH, prEvent(eventBase))
}

beforeEach(async () => {
  cwd = await mkdtemp(join(tmpdir(), 'sdlc-ci-'))
  env = { PATH: process.env.PATH, GITHUB_EVENT_PATH: join(cwd, 'event.json'), GITHUB_STEP_SUMMARY: join(cwd, 'summary.md') }
  await buildHistory(DEFAULT_LIST)
})
afterEach(async () => { await rm(cwd, { recursive: true, force: true }) })

async function invoke(args = ['ci', 'gate', '--json']) {
  let stdout = ''
  let stderr = ''
  const exitCode = await runCli(args, { cwd, env, stdout: text => { stdout += text }, stderr: text => { stderr += text } })
  return { exitCode, stdout, stderr, json: args.includes('--json') ? JSON.parse(stdout) : null }
}

describe('REQ-CI-05, REQ-TOOLS-02 AC-2: S0 gate', () => {
  it('registers real ci run(args, ctx), accepts marker, parses paths, writes summary', async () => {
    const result = await invoke()
    expect(result.exitCode).toBe(0)
    expect(Object.keys(result.json)).toEqual(['ok', 'command', 'data', 'errors'])
    expect(result.json).toMatchObject({ ok: true, command: 'ci', errors: [] })
    expect(result.json.data.checks.map((/** @type {{status: string}} */ check) => check.status)).toEqual(['pass', 'pass', 'pass', 'pass', 'pass', 'skip', 'pass', 'skip'])
    expect(result.json.data.checks.find((/** @type {{name: string}} */ check) => check.name === 'requires')).toMatchObject({ status: 'skip' })
    expect(await readFile(env.GITHUB_STEP_SUMMARY, 'utf8')).toContain('| pr-marker | pass |')
  })

  it.each(['', null, '<!-- sdlc:pr v2 -->', '<!--sdlc:pr v1-->'])('fails missing/malformed marker %j', async body => {
    await writeFile(env.GITHUB_EVENT_PATH, JSON.stringify({ pull_request: { ...eventBase, body } }))
    const result = await invoke()
    expect(result.exitCode).toBe(1)
    expect(result.json.errors[0]).toBe('pr-marker: PR body must contain <!-- sdlc:pr v1 -->; use sdlc pr')
    expect(await readFile(env.GITHUB_STEP_SUMMARY, 'utf8')).toContain('&lt;!-- sdlc:pr v1 --&gt;')
  })

  it('fails PR 52 (marker plus three empty sections) naming each section', async () => {
    const body = '<!-- sdlc:pr v1 -->\n### SDLC\n\nTicket: [JAM-358](https://linear.app/issue/JAM-358)\n<!-- /sdlc:pr -->\n\n## Summary\n\n## Verification\n\n## Risks and follow-up\n\n  '
    await writeFile(env.GITHUB_EVENT_PATH, JSON.stringify({ pull_request: { ...eventBase, body } }))
    const result = await invoke()
    expect(result.exitCode).toBe(1)
    expect(result.json.errors.filter((/** @type {string} */ error) => error.startsWith('pr-body'))).toHaveLength(1)
    expect(result.json.errors.find((/** @type {string} */ error) => error.startsWith('pr-body'))).toMatch(/^pr-body: Summary: section is empty; .*Verification: section is empty; .*Risks: section is empty/)
    expect(result.json.data.checks.find((/** @type {any} */ check) => check.name === 'pr-body').status).toBe('fail')
  })
  it('passes a good body and reports pr-body pass', async () => {
    const result = await invoke()
    expect(result.json.data.checks.find((/** @type {any} */ check) => check.name === 'pr-body')).toMatchObject({ status: 'pass' })
  })
  it.each([
    ['marker only', '<!-- sdlc:pr v1 -->'],
    ['placeholders', `<!-- sdlc:pr v1 -->\n## Summary\nTBD\n## Verification\nNone\n## Risks\nN/A\n`],
    ['no Verification', `<!-- sdlc:pr v1 -->\n## Summary\n${SUMMARY}\n## Risks\n${RISKS}\n`],
    ['CRLF empty', '<!-- sdlc:pr v1 -->\r\n## Summary\r\n\r\n## Verification\r\n\r\n## Risks\r\n\r\n'],
  ])('fails %s', async (_name, body) => {
    await writeFile(env.GITHUB_EVENT_PATH, JSON.stringify({ pull_request: { ...eventBase, body } }))
    const result = await invoke()
    expect(result.exitCode).toBe(1)
    expect(result.json.errors.join()).toMatch(/pr-body: /)
  })
  it('skips tests when the body check fails', async () => {
    await writeFile(env.GITHUB_EVENT_PATH, JSON.stringify({ pull_request: { ...eventBase, body: '<!-- sdlc:pr v1 -->' } }))
    env.SDLC_TEST_COMMAND = 'touch must-not-exist'
    const result = await invoke()
    expect(result.json.data.checks.at(-1)).toMatchObject({ name: 'tests', status: 'skip' })
    await expect(readFile(join(cwd, 'must-not-exist'))).rejects.toThrow()
  })

  it('accepts duplicate exact markers without interpreting shell data in body', async () => {
    await writeFile(env.GITHUB_EVENT_PATH, prEvent(eventBase, { body: `<!-- sdlc:pr v1 --> $(exit 7) <!-- sdlc:pr v1 -->\n${attest(eventBase.head.sha)}\n\n${goodSections}` }))
    expect((await invoke()).exitCode).toBe(0)
  })

  it.each(['missing', 'invalid-json', 'no-pr'])('fails closed on %s PR event', async state => {
    if (state === 'missing') delete env.GITHUB_EVENT_PATH
    if (state === 'invalid-json') await writeFile(env.GITHUB_EVENT_PATH, '{')
    if (state === 'no-pr') await writeFile(env.GITHUB_EVENT_PATH, '{}')
    expect((await invoke()).exitCode).toBe(1)
  })

  it.each(['missing', 'empty', 'invalid'])('fails %s protected paths at the base commit', async state => {
    await buildHistory(state === 'missing' ? null : state === 'empty' ? '# only comments\n' : '../outside/**\n')
    const result = await invoke()
    expect(result.exitCode).toBe(1)
    expect(result.json.errors[0]).toMatch(/^protected-paths:/)
  })

  it('flags a PR that changes a protected path', async () => {
    await buildHistory(DEFAULT_LIST, { '.github/workflows/x.yml': 'on: push\n' })
    const result = await invoke()
    expect(result.exitCode).toBe(1)
    expect(result.json.errors).toEqual([expect.stringMatching(/^protected-changes: PR changes 1 protected path\(s\).*\.github\/workflows\/x\.yml/)])
  })

  it('trusts the base list: a PR cannot unprotect itself by editing the list or deleting entries', async () => {
    await buildHistory(DEFAULT_LIST, { '.sdlc/protected-paths': 'nothing/**\n', 'web/e2e/t.js': 'x\n' })
    const result = await invoke()
    expect(result.exitCode).toBe(1)
    const message = result.json.errors[0]
    expect(message).toContain('.sdlc/protected-paths')
    expect(message).toContain('web/e2e/t.js')
  })

  it('treats a rename away from a protected path as a protected change', async () => {
    // protected file exists in base, then is renamed away in head
    await buildHistory(DEFAULT_LIST + 'docs/locked.md\n')
    await mkdir(join(cwd, 'docs'), { recursive: true })
    await writeFile(join(cwd, 'docs/locked.md'), 'L\n')
    git('add', '-A'); git('commit', '-qm', 'add locked')
    const base = git('rev-parse', 'HEAD')
    await rename(join(cwd, 'docs/locked.md'), join(cwd, 'docs/open.md'))
    git('add', '-A'); git('commit', '-qm', 'move')
    await writeFile(env.GITHUB_EVENT_PATH, JSON.stringify({ pull_request: { ...eventBase, base: { sha: base }, head: { sha: git('rev-parse', 'HEAD') }, body: '<!-- sdlc:pr v1 -->' } }))
    const result = await invoke()
    expect(result.json.errors[0]).toMatch(/docs\/locked\.md/)
  })

  it('runs trusted shell syntax/quoting with caller cwd and keeps stdout JSON-only', async () => {
    env.SDLC_TEST_COMMAND = 'printf "%s" "quoted value" > "proof file" && printf "test output"'
    const result = await invoke()
    expect(result.exitCode).toBe(0)
    expect(result.stdout.trim().split('\n')).toHaveLength(1)
    expect(result.stderr).toBe('test output')
    expect(await readFile(join(cwd, 'proof file'), 'utf8')).toBe('quoted value')
    expect(result.json.data.checks[6].status).toBe('pass')
  })

  it.each([['exit 7', 'exited 7'], ['kill -TERM $$', 'terminated by SIGTERM']])('fails test command %s', async (command, message) => {
    env.SDLC_TEST_COMMAND = command
    const result = await invoke()
    expect(result.exitCode).toBe(1)
    expect(result.json.errors).toEqual([`tests: test command ${message}`])
  })

  it('does not execute tests after structural failure', async () => {
    await writeFile(env.GITHUB_EVENT_PATH, '{}')
    env.SDLC_TEST_COMMAND = 'touch must-not-exist'
    const result = await invoke()
    expect(result.json.data.checks.find((/** @type {{name: string}} */ check) => check.name === 'tests')).toMatchObject({ status: 'skip', message: 'prerequisite checks failed' })
    await expect(readFile(join(cwd, 'must-not-exist'))).rejects.toThrow()
  })

  it('fails closed on summary write error', async () => {
    env.GITHUB_STEP_SUMMARY = cwd
    expect((await invoke()).json.errors).toEqual(['summary: cannot write GITHUB_STEP_SUMMARY'])
  })

  it('works outside Actions when summary path is absent', async () => {
    delete env.GITHUB_STEP_SUMMARY
    expect((await invoke()).exitCode).toBe(0)
  })

  it('renders human diagnostics and usage exit 2', async () => {
    expect((await invoke(['ci', 'gate'])).stdout).toContain('pr-marker')
    for (const args of [[], ['wrong'], ['gate', '--unknown'], ['gate', 'extra']]) {
      const result = await invoke(['ci', ...args, '--json'])
      expect(result.exitCode).toBe(2)
      expect(result.json.errors).toEqual(['usage: sdlc ci gate [--json]'])
    }
  })
})

describe('REQ-CI-05, REQ-CONT-03 workflow contract', () => {
  const root = new URL('../', import.meta.url)
  const read = (/** @type {string} */ path) => readFile(new URL(path, root), 'utf8')

  it('keeps one container gate with explicit pending digest and read-only credentials', async () => {
    const workflow = await read('.github/workflows/gate.yml')
    expect(workflow).toContain('workflow_call:')
    expect(workflow.match(/^  [\w-]+:\n    runs-on:/gm)).toHaveLength(1)
    expect(workflow).toContain('  gate:\n')
    const lock = (await read('image.lock')).trim()
    const digest = lock.match(/^digest:\s*(sha256:[a-f0-9]{64})$/m)?.[1]
    if (lock) expect(digest).toMatch(/^sha256:[a-f0-9]{64}$/)
    else expect(workflow).toContain('PLACEHOLDER: image.lock on s0/image is empty')
    expect(workflow).toContain(`ghcr.io/jamesmillerblog/agent-tools/sdlc@${digest || 'sha256:IMAGE_LOCK_PENDING_T12'}`)
    expect(workflow).toContain('packages: read')
    expect(workflow).toContain('username: ${{ github.actor }}')
    expect(workflow).toContain('password: ${{ secrets.GITHUB_TOKEN }}')
    expect(workflow).toContain('persist-credentials: false')
    expect(workflow).toContain('SDLC_TEST_COMMAND: ${{ inputs.test-command }}')
    // 24f9422 (one source per required context) replaced the bare `run: sdlc ci gate` with a
    // live-PR read: the gate judges the live PR body and head (not the stale event payload of
    // a rerun), fails when superseded, and needs pull-requests: read from every caller.
    expect(workflow).toContain('pull-requests: read')
    expect(workflow).toContain('Read the live pull request')
    expect(workflow).toContain('LIVE_EVENT_OUT: ${{ runner.temp }}/live-event.json')
    expect(workflow).toContain('superseded')
    expect(workflow).toContain('GITHUB_EVENT_PATH="$LIVE_EVENT_OUT" sdlc ci gate')
    expect(workflow).not.toContain('pull_request_target')
    for (const line of workflow.matchAll(/uses: actions\/[^@]+@([^\s]+)/g)) {
      expect(line[1]).toMatch(/^[a-f0-9]{40}$/)
    }
  })

  it('renders setup-compatible SHA-pinned caller without copied run logic', async () => {
    const sha = 'a'.repeat(40)
    const template = await read('templates/repo/sdlc.yml.tmpl')
    const rendered = template.replaceAll('{{WORKFLOW_REF}}', sha)
    expect(rendered).toContain(`uses: JamesMillerBlog/agent-tools/.github/workflows/gate.yml@${sha}`)
    expect(rendered).toContain('packages: read')
    expect(rendered).toContain('types: [opened, synchronize, reopened, edited]')
    expect(rendered).toContain("test-command: 'pnpm install --frozen-lockfile && pnpm test'")
    expect(rendered).not.toMatch(/^\s+(run|paths):/m)
    expect(rendered).not.toContain('{{')
    const self = await read('.github/workflows/self-gate.yml')
    expect(self).toContain('  sdlc:\n    uses: ./.github/workflows/gate.yml')
    expect(self).not.toMatch(/^\s+paths:/m)
  })
})

describe('REQ-CI-05 protected-paths portable syntax and summary', () => {
  it('parses whitespace, CRLF, comments, filenames and portable globs', () => {
    expect(parseProtectedPaths(' # header\r\n\r\n .github/CODEOWNERS \r\nweb/e2e/**\r\nsrc/test?.js\n')).toEqual([
      '.github/CODEOWNERS', 'web/e2e/**', 'src/test?.js',
    ])
  })
  it.each(['', '# comment', '/absolute', '../up', 'web/../up', './relative', 'two words', '!negate', 'a\\b', 'a\u0000b', 'a//b', '[invalid'])('rejects invalid entry %j', value => {
    expect(() => parseProtectedPaths(value)).toThrow()
  })
  it('escapes summary cells against HTML, pipe and newline injection', () => {
    expect(renderSummary([{ name: '<script>', status: 'fail', message: 'a|b\nc&d' }])).toContain('| &lt;script&gt; | fail | a&#124;b c&amp;d |')
  })
})

describe('REQ-TOOLS-05 secrets-only privacy check in the gate', () => {
  /** Fake secret generated at test time; never a literal in the repo. */
  const fakeSecret = () => `gh${'p'}_${[...Array(36)].map(() => 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'[Math.floor(Math.random() * 62)]).join('')}`
  const body = goodBody
  const set = (/** @type {any} */ patch) => writeFile(env.GITHUB_EVENT_PATH, JSON.stringify({ pull_request: { ...eventBase, body, ...patch } }))

  it('passes a clean PR without any denylist configured', async () => {
    const result = await invoke()
    expect(result.json.data.checks.find((/** @type {any} */ c) => c.name === 'privacy-secrets').status).toBe('pass')
  })

  it.each(['title', 'body'])('fails on a secret in the PR %s without echoing it', async field => {
    const secret = fakeSecret()
    await set({ [field]: field === 'body' ? `${body}\n${secret}` : `fix ${secret}` })
    const result = await invoke()
    expect(result.exitCode).toBe(1)
    expect(result.json.errors.join()).toMatch(/privacy-secrets: .*secret \(/)
    expect(result.stdout + result.stderr + await readFile(env.GITHUB_STEP_SUMMARY, 'utf8')).not.toContain(secret)
  })

  it('fails on a secret in a commit message', async () => {
    const secret = fakeSecret()
    const git = (/** @type {string[]} */ ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], { cwd, encoding: 'utf8' }).trim()
    await writeFile(join(cwd, 'c.txt'), 'c\n')
    git('add', 'c.txt'); git('commit', '-qm', `oops ${secret}`)
    await set({ head: { sha: git('rev-parse', 'HEAD') } })
    const result = await invoke()
    expect(result.exitCode).toBe(1)
    expect(result.json.errors.join()).toContain('commit-messages')
    expect(JSON.stringify(result.json)).not.toContain(secret)
  })

  it('fails closed when gitleaks is missing', async () => {
    // PATH with git only, so the failure is gitleaks and not git.
    await mkdir(join(cwd, 'only-git'))
    await symlink(execFileSync('which', ['git'], { encoding: 'utf8' }).trim(), join(cwd, 'only-git/git'))
    env.PATH = join(cwd, 'only-git')
    const result = await invoke()
    expect(result.exitCode).toBe(1)
    expect(result.json.errors.join()).toContain('gitleaks not found')
  })

  it('trusts a checkout owned by another user (git dubious ownership in the container)', async () => {
    // Wrapper behaves like git on a foreign-owned tree: refuses unless safe.directory is passed with -c.
    const real = execFileSync('which', ['git'], { encoding: 'utf8' }).trim()
    await mkdir(join(cwd, 'strict-git'))
    await writeFile(join(cwd, 'strict-git/git'), `#!/bin/sh\ncase "$*" in *"safe.directory=${cwd}"*) exec ${real} "$@";; esac\necho "fatal: detected dubious ownership" >&2\nexit 128\n`, { mode: 0o755 })
    env.PATH = `${join(cwd, 'strict-git')}:${env.PATH}`
    const result = await invoke()
    expect(result.json.data.checks.find((/** @type {any} */ c) => c.name === 'privacy-secrets').status).toBe('pass')
  })

  it('fails closed on unreadable history (bad SHAs)', async () => {
    await set({ base: { sha: 'f'.repeat(40) } })
    const result = await invoke()
    expect(result.exitCode).toBe(1)
    expect(result.json.errors.join()).toContain('cannot read commit messages')
  })
})

describe('protected-path globs', () => {
  it.each([
    ['.sdlc/**', '.sdlc/protected-paths', true],
    ['.sdlc/**', '.sdlc', false],
    ['patches/cp2/**', 'patches/cp2/deep/x.json', true],
    ['patches/cp2/**', 'patches/cp25/x.json', false],
    ['orca.yaml', 'orca.yaml', true],
    ['orca.yaml', 'sub/orca.yaml', false],
    ['bin/*.mjs', 'bin/grant-valid.mjs', true],
    ['bin/*.mjs', 'bin/lib/x.mjs', false],
    ['a?c', 'abc', true],
    ['a?c', 'a/c', false],
    ['src/c+d.js', 'src/c+d.js', true],
    ['src/c+d.js', 'src/ccd.js', false],
  ])('%s vs %s -> %s', async (glob, file, expected) => {
    const { globToRegExp } = await import('../src/lib/protected.js')
    expect(globToRegExp(glob).test(file)).toBe(expected)
  })
})

describe('admin protected-paths patch (JAM-355)', () => {
  it('applies cleanly to the current list and yields a valid list', async () => {
    const root = new URL('../', import.meta.url).pathname
    // Before the admin landing the patch applies forward; once landed it is already in the list (reverse applies).
    const applies = (/** @type {string[]} */ flags) => { try { execFileSync('git', ['apply', '--check', ...flags, 'patches/cp5/protected-paths.patch'], { cwd: root, stdio: 'ignore' }); return true } catch { return false } }
    expect(applies([]) || applies(['-R'])).toBe(true)
    const lines = (await readFile(join(root, 'patches/cp5/protected-paths.patch'), 'utf8')).split('\n').filter(line => line.startsWith('+') && !line.startsWith('+++')).map(line => line.slice(1))
    expect(parseProtectedPaths(`${await readFile(join(root, '.sdlc/protected-paths'), 'utf8')}${lines.join('\n')}\n`).length).toBeGreaterThan(10)
  })
})

describe('JAM-355 attestation in the gate', () => {
  const gateErrors = async () => (await invoke()).json.errors.filter((/** @type {string} */ e) => e.startsWith('attestation:'))
  const set = (/** @type {Record<string, unknown>} */ patch) => writeFile(env.GITHUB_EVENT_PATH, prEvent(eventBase, patch))

  it('passes a container-made App PR attested at the current head', async () => {
    const result = await invoke()
    expect(result.exitCode).toBe(0)
    expect(result.json.data.checks.find((/** @type {any} */ c) => c.name === 'attestation')).toMatchObject({ status: 'pass' })
  })

  it('host-made PR (author is the human, no attestation) fails the gate', async () => {
    await set({ body: 'Summary\n<!-- sdlc:pr v1 -->', user: { login: 'JamesMillerBlog' } })
    const result = await invoke()
    expect(result.exitCode).toBe(1)
    expect(await gateErrors()).toEqual([`attestation: PR author must be ${APP_LOGIN}; host-made PRs fail`])
  })

  it('app-authored PR with only the literal marker (forgeable v1) fails', async () => {
    await set({ body: 'Summary\n<!-- sdlc:pr v1 -->' })
    expect((await invoke()).exitCode).toBe(1)
    expect((await gateErrors())[0]).toMatch(/no container attestation block/)
  })

  it('attestation for another head fails (replay after a new push)', async () => {
    await set({ body: `<!-- sdlc:pr v1 -->\n${attest('9'.repeat(40))}` })
    expect((await gateErrors())[0]).toMatch(/different head commit/)
  })

  it('certificate from an untrusted CA fails', async () => {
    await set({ body: `<!-- sdlc:pr v1 -->\n${attest(eventBase.head.sha, { ca: generateKeyPair() })}` })
    expect((await gateErrors())[0]).toMatch(/not signed by the trust anchor/)
  })

  it('certificate for another repository fails', async () => {
    await set({ body: `<!-- sdlc:pr v1 -->\n${attest(eventBase.head.sha, { repo: 'other/repo' })}` })
    expect((await gateErrors())[0]).toMatch(/repository mismatch/)
  })

  it('expired certificate fails against the trusted PR update time', async () => {
    await set({ body: `<!-- sdlc:pr v1 -->\n${attest(eventBase.head.sha, { now: Date.now() - 13 * 3600 * 1000 })}` })
    expect((await gateErrors())[0]).toMatch(/not valid at the PR update time/)
  })

  it('tampered signature and garbage blocks fail without echoing input', async () => {
    const good = attest(eventBase.head.sha)
    const payload = JSON.parse(Buffer.from(/ v1 ([\w-]+) -->/.exec(good)?.[1] ?? '', 'base64url').toString())
    payload.sig = Buffer.alloc(64, 1).toString('base64')
    const forged = `<!-- sdlc:attest v1 ${Buffer.from(JSON.stringify(payload)).toString('base64url')} -->`
    await set({ body: `<!-- sdlc:pr v1 -->\n${forged}` })
    expect((await gateErrors())[0]).toMatch(/head signature invalid/)
    await set({ body: '<!-- sdlc:pr v1 -->\n<!-- sdlc:attest v1 bm90LWpzb24 -->' })
    expect((await gateErrors())[0]).toBe('attestation: attestation malformed')
  })

  it('missing anchor fails closed', async () => {
    const attestModule = await import('../src/lib/attest.js')
    const original = ca.publicB64
    expect(attestModule.verifyAttestation({ body: attest(eventBase.head.sha), repo: 'owner/repo', head: eventBase.head.sha, author: APP_LOGIN, at: Date.now(), anchor: '' }).message).toMatch(/trust anchor .* missing/)
    expect(original).toBeTruthy()
  })
})
