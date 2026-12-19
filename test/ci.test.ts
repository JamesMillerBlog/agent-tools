import { cp, mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { runCli } from '../src/cli.ts'
import { copyFixture } from './helpers/check-repo.ts'
import { required } from './helpers/required.ts'
import { parseProtectedPaths, renderSummary } from '../src/commands/ci.ts'

type GateEnvelope = {
  ok: boolean
  command: string
  data: { checks: { name: string; status: string; message: string }[] }
  errors: string[]
}

let cwd = ''
let eventPath = ''
let summaryPath = ''
let env: NodeJS.ProcessEnv = {}
let eventBase: { title: string; base: { sha: string }; head: { sha: string } } = {
  title: '',
  base: { sha: '' },
  head: { sha: '' },
}
beforeEach(async () => {
  cwd = await mkdtemp(join(tmpdir(), 'sdlc-ci-'))
  await mkdir(join(cwd, '.sdlc'))
  await writeFile(
    join(cwd, '.sdlc/protected-paths'),
    '# locked later in S2\nweb/e2e/**\n.github/workflows/**\n.sdlc/**\n',
  )
  eventPath = join(cwd, 'event.json')
  summaryPath = join(cwd, 'summary.md')
  env = { PATH: process.env.PATH, GITHUB_EVENT_PATH: eventPath, GITHUB_STEP_SUMMARY: summaryPath }
  // Real git history so the secrets check reads base..head commit messages.
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], {
      cwd,
      encoding: 'utf8',
    }).trim()
  git('init', '-q')
  await writeFile(join(cwd, 'a.txt'), 'a\n')
  git('add', 'a.txt')
  git('commit', '-qm', 'base')
  const base = git('rev-parse', 'HEAD')
  await writeFile(join(cwd, 'b.txt'), 'b\n')
  git('add', 'b.txt')
  git('commit', '-qm', 'feat: change')
  eventBase = { title: 'feat: change', base: { sha: base }, head: { sha: git('rev-parse', 'HEAD') } }
  await writeFile(eventPath, JSON.stringify({ pull_request: { ...eventBase, body: 'Summary\n<!-- sdlc:pr v1 -->' } }))
})
afterEach(async () => {
  await rm(cwd, { recursive: true, force: true })
})

async function invoke(args = ['ci', 'gate', '--json']) {
  let stdout = ''
  let stderr = ''
  const exitCode = await runCli(args, {
    cwd,
    env,
    stdout: text => {
      stdout += text
    },
    stderr: text => {
      stderr += text
    },
  })
  // reason: the gate envelope shape is asserted by these tests; JSON.parse types it as any.
  const json: GateEnvelope = args.includes('--json')
    ? (JSON.parse(stdout) as GateEnvelope)
    : { ok: false, command: '', data: { checks: [] }, errors: [] }
  return { exitCode, stdout, stderr, json }
}

describe('REQ-CI-05, REQ-TOOLS-02 AC-2: S0 gate', () => {
  it('registers real ci run(args, ctx), accepts marker, parses paths, writes summary', async () => {
    const result = await invoke()
    expect(result.exitCode).toBe(0)
    expect(Object.keys(result.json)).toEqual(['ok', 'command', 'data', 'errors'])
    expect(result.json).toMatchObject({ ok: true, command: 'ci', errors: [] })
    expect(result.json.data.checks.map((check: { status: string }) => check.status)).toEqual([
      'pass',
      'pass',
      'pass',
      'skip',
      'skip',
    ])
    expect(await readFile(summaryPath, 'utf8')).toContain('| pr-marker | pass |')
  })

  it.each(['', null, '<!-- sdlc:pr v2 -->', '<!--sdlc:pr v1-->'])('fails missing/malformed marker %j', async body => {
    await writeFile(eventPath, JSON.stringify({ pull_request: { ...eventBase, body } }))
    const result = await invoke()
    expect(result.exitCode).toBe(1)
    expect(result.json.errors[0]).toBe('pr-marker: PR body must contain <!-- sdlc:pr v1 -->; use sdlc pr')
    expect(await readFile(summaryPath, 'utf8')).toContain('&lt;!-- sdlc:pr v1 --&gt;')
  })

  it('accepts duplicate exact markers without interpreting shell data in body', async () => {
    await writeFile(
      eventPath,
      JSON.stringify({ pull_request: { ...eventBase, body: '<!-- sdlc:pr v1 --> $(exit 7) <!-- sdlc:pr v1 -->' } }),
    )
    expect((await invoke()).exitCode).toBe(0)
  })

  it.each(['missing', 'invalid-json', 'no-pr'])('fails closed on %s PR event', async state => {
    if (state === 'missing') delete env.GITHUB_EVENT_PATH
    if (state === 'invalid-json') await writeFile(eventPath, '{')
    if (state === 'no-pr') await writeFile(eventPath, '{}')
    expect((await invoke()).exitCode).toBe(1)
  })

  it.each(['missing', 'empty', 'invalid'])('fails %s protected paths', async state => {
    const path = join(cwd, '.sdlc/protected-paths')
    if (state === 'missing') await rm(path)
    if (state === 'empty') await writeFile(path, '# only comments\n')
    if (state === 'invalid') await writeFile(path, '../outside/**\n')
    const result = await invoke()
    expect(result.exitCode).toBe(1)
    expect(result.json.errors[0]).toMatch(/^protected-paths:/)
  })

  it('runs trusted shell syntax/quoting with caller cwd and keeps stdout JSON-only', async () => {
    env.SDLC_TEST_COMMAND = 'printf "%s" "quoted value" > "proof file" && printf "test output"'
    const result = await invoke()
    expect(result.exitCode).toBe(0)
    expect(result.stdout.trim().split('\n')).toHaveLength(1)
    expect(result.stderr).toBe('test output')
    expect(await readFile(join(cwd, 'proof file'), 'utf8')).toBe('quoted value')
    expect(required(result.json.data.checks[3]).status).toBe('pass')
  })

  it.each([
    ['exit 7', 'exited 7'],
    ['kill -TERM $$', 'terminated by SIGTERM'],
  ])('fails test command %s', async (command, message) => {
    env.SDLC_TEST_COMMAND = command
    const result = await invoke()
    expect(result.exitCode).toBe(1)
    expect(result.json.errors).toEqual([`tests: test command ${message}`])
  })

  it('does not execute tests after structural failure', async () => {
    await writeFile(eventPath, '{}')
    env.SDLC_TEST_COMMAND = 'touch must-not-exist'
    const result = await invoke()
    expect(result.json.data.checks[3]).toMatchObject({ status: 'skip', message: 'prerequisite checks failed' })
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
  const read = (path: string) => readFile(new URL(path, root), 'utf8')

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
    expect(workflow).toContain('run: sdlc ci gate')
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
      '.github/CODEOWNERS',
      'web/e2e/**',
      'src/test?.js',
    ])
  })
  it.each([
    '',
    '# comment',
    '/absolute',
    '../up',
    'web/../up',
    './relative',
    'two words',
    '!negate',
    'a\\b',
    'a\u0000b',
    'a//b',
    '[invalid',
  ])('rejects invalid entry %j', value => {
    expect(() => parseProtectedPaths(value)).toThrow()
  })
  it('escapes summary cells against HTML, pipe and newline injection', () => {
    expect(renderSummary([{ name: '<script>', status: 'fail', message: 'a|b\nc&d' }])).toContain(
      '| &lt;script&gt; | fail | a&#124;b c&amp;d |',
    )
  })
})

describe('REQ-TOOLS-05 secrets-only privacy check in the gate', () => {
  /** Fake secret generated at test time; never a literal in the repo. */
  const fakeSecret = () =>
    ['gh', 'p', '_'].join('') +
    Array.from(
      { length: 36 },
      () => 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'[Math.floor(Math.random() * 62)],
    ).join('')
  const body = '<!-- sdlc:pr v1 -->'
  const set = (patch: Record<string, unknown>) =>
    writeFile(eventPath, JSON.stringify({ pull_request: { ...eventBase, body, ...patch } }))

  it('passes a clean PR without any denylist configured', async () => {
    const result = await invoke()
    expect(required(result.json.data.checks.find(c => c.name === 'privacy-secrets')).status).toBe('pass')
  })

  it.each(['title', 'body'])('fails on a secret in the PR %s without echoing it', async field => {
    const secret = fakeSecret()
    await set({ [field]: field === 'body' ? `${body}\n${secret}` : `fix ${secret}` })
    const result = await invoke()
    expect(result.exitCode).toBe(1)
    expect(result.json.errors.join()).toMatch(/privacy-secrets: .*secret \(/)
    expect(result.stdout + result.stderr + (await readFile(summaryPath, 'utf8'))).not.toContain(secret)
  })

  it('fails on a secret in a commit message', async () => {
    const secret = fakeSecret()
    const git = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], {
        cwd,
        encoding: 'utf8',
      }).trim()
    await writeFile(join(cwd, 'c.txt'), 'c\n')
    git('add', 'c.txt')
    git('commit', '-qm', `oops ${secret}`)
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
    await writeFile(
      join(cwd, 'strict-git/git'),
      `#!/bin/sh\ncase "$*" in *"safe.directory=${cwd}"*) exec ${real} "$@";; esac\necho "fatal: detected dubious ownership" >&2\nexit 128\n`,
      { mode: 0o755 },
    )
    env.PATH = `${join(cwd, 'strict-git')}:${String(env.PATH)}`
    const result = await invoke()
    expect(required(result.json.data.checks.find(c => c.name === 'privacy-secrets')).status).toBe('pass')
  })

  it('fails closed on unreadable history (bad SHAs)', async () => {
    await set({ base: { sha: 'f'.repeat(40) } })
    const result = await invoke()
    expect(result.exitCode).toBe(1)
    expect(result.json.errors.join()).toContain('cannot read commit messages')
  })
})

describe('REQ-TOOLS-09 gate row code-standards', () => {
  it('skips with "not opted in" when the repo has no .sdlc/check.json, and lists the row in the summary', async () => {
    const result = await invoke()
    expect(result.exitCode).toBe(0)
    expect(result.json.data.checks[4]).toEqual({ name: 'code-standards', status: 'skip', message: 'not opted in' })
    expect(await readFile(summaryPath, 'utf8')).toContain('| code-standards | skip | not opted in |')
  })

  it('fails the gate when an opted-in repo has a lint error', { timeout: 120_000 }, async () => {
    const fixture = await copyFixture('lint-any')
    try {
      await cp(fixture, cwd, { recursive: true, force: true })
    } finally {
      await rm(fixture, { recursive: true, force: true })
    }
    const result = await invoke()
    expect(result.exitCode).toBe(1)
    const row = required(result.json.data.checks.find(c => c.name === 'code-standards'))
    expect(row.status).toBe('fail')
    expect(row.message).toContain('eslint')
    expect(result.json.errors.join()).toContain('code-standards:')
  })

  it('does not run when an earlier row failed', async () => {
    await writeFile(eventPath, '{}')
    const result = await invoke()
    expect(result.json.data.checks[4]).toMatchObject({
      name: 'code-standards',
      status: 'skip',
      message: 'prerequisite checks failed',
    })
  })
})
