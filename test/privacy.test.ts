import { execFileSync, spawnSync } from 'node:child_process'
import { chmod, mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomBytes } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runCli } from '../src/cli.ts'
import { run as runPr } from '../src/commands/pr.ts'
import { dig } from '../src/lib/json.ts'
import { parseEnvelope } from './helpers/json.ts'
import { parseDenylist } from '../src/lib/privacy.ts'

const root = fileURLToPath(new URL('../', import.meta.url))
const bin = join(root, 'bin/sdlc')
type PrivacyEnvelope = {
  ok: boolean
  command: string
  errors: string[]
  data: { clean?: boolean; findings: Record<string, unknown>[]; installed: string[] }
}
const word = () => `zq${randomBytes(6).toString('hex')}` // synthetic private term, generated per test
// Synthetic secret shaped like a GitHub PAT, assembled at runtime so no literal exists in the repo.
const fakeSecret = () =>
  ['gh', 'p', '_'].join('') +
  [...randomBytes(36)].map(byte => 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'[byte % 62]).join('')
const hasGitleaks = spawnSync('gitleaks', ['version']).status === 0
if (!hasGitleaks && process.env.CI) throw new Error('gitleaks must be installed in CI')

let dir = ''
let home = ''
let repo = ''
let denylist = ''
let terms: [string, string] = ['', '']
let env: NodeJS.ProcessEnv = {}

const git = (...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=Tester', '-c', 'user.email=tester@example.test', ...args], {
    cwd: repo,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' },
  }).trim()
const commit = async (files: Record<string, string>, message = 'chore: change') => {
  for (const [name, content] of Object.entries(files)) {
    await mkdir(join(repo, name, '..'), { recursive: true })
    await writeFile(join(repo, name), content)
    git('add', '--', name)
  }
  git('commit', '-qm', message)
  return git('rev-parse', 'HEAD')
}
async function writeTerms(text: string, mode = 0o600) {
  await writeFile(denylist, text)
  await chmod(denylist, mode)
}
async function invoke(args: string[], extra: Parameters<typeof runCli>[1] = {}) {
  let stdout = ''
  let stderr = ''
  const exitCode = await runCli(args, {
    cwd: repo,
    env,
    stdout: t => {
      stdout += t
    },
    stderr: t => {
      stderr += t
    },
    ...extra,
  })
  return { exitCode, stdout, stderr, all: stdout + stderr }
}
const json = async (args: string[]) => {
  const result = await invoke([...args, '--json'])
  // reason: tests assert the envelope fields they read; JSON.parse types it as any.
  return { ...result, body: JSON.parse(result.stdout) as PrivacyEnvelope }
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'sdlc-privacy-'))
  repo = join(dir, 'repo')
  await mkdir(repo)
  denylist = join(dir, 'terms')
  terms = [word(), word()]
  await writeTerms(`# synthetic\n\n${terms[0]}\n  ${terms[1].toUpperCase()}  \n`)
  home = join(dir, 'home')
  env = { PATH: process.env.PATH, HOME: home, SDLC_PRIVATE_TERMS: denylist }
  git('init', '-q', '-b', 'main')
  await commit({ 'README.md': 'hello\n' }, 'init')
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('denylist loading fails closed', () => {
  it('parses comments, blanks, trimming and keeps original line numbers', () => {
    expect(parseDenylist('# c\n\n Foo \r\nbar')).toEqual([
      { line: 3, needle: 'foo' },
      { line: 4, needle: 'bar' },
    ])
  })
  it.each([
    ['missing', async () => rm(denylist)],
    ['group-readable', async () => chmod(denylist, 0o640)],
    ['world-readable', async () => chmod(denylist, 0o604)],
    ['empty of terms', async () => writeTerms('# only comments\n')],
  ])('refuses when denylist is %s, naming no content', async (_name, mutate) => {
    await mutate()
    const result = await json(['privacy', 'scan-text', '--file', join(repo, 'README.md')])
    expect(result.exitCode).toBe(1)
    expect(result.body.ok).toBe(false)
    for (const term of terms) expect(result.all.toLowerCase()).not.toContain(term)
  })
  it('refuses a directory and an unset HOME with no override', async () => {
    env.SDLC_PRIVATE_TERMS = dir
    expect((await invoke(['privacy', 'scan-text', '--file', 'README.md'])).exitCode).toBe(1)
    delete env.SDLC_PRIVATE_TERMS
    delete env.HOME
    expect((await invoke(['privacy', 'scan-text', '--file', 'README.md'])).exitCode).toBe(1)
  })
  it('reads ~/.config/sdlc/private-terms by default', async () => {
    delete env.SDLC_PRIVATE_TERMS
    await mkdir(join(home, '.config/sdlc'), { recursive: true })
    await writeFile(join(home, '.config/sdlc/private-terms'), `${terms[0]}\n`, { mode: 0o600 })
    await writeFile(join(repo, 'n.txt'), `has ${terms[0]}\n`)
    expect((await invoke(['privacy', 'scan-text', '--file', 'n.txt'])).exitCode).toBe(1)
  })
  it('secrets-only ignores a missing denylist and does not match terms', async () => {
    await writeFile(join(repo, 'n.txt'), `has ${terms[0]}\n`)
    await rm(denylist)
    const result = await json(['privacy', 'scan-text', '--file', 'n.txt', '--secrets-only'])
    expect(result.exitCode).toBe(0)
    expect(result.body.data).toMatchObject({ clean: true })
  })
})

describe.skipIf(!hasGitleaks)('scan-text', () => {
  it('passes clean text, case-insensitively flags terms by denylist line only', async () => {
    await writeFile(join(repo, 'ok.txt'), 'nothing here\n')
    expect((await invoke(['privacy', 'scan-text', '--file', 'ok.txt'])).exitCode).toBe(0)
    await writeFile(join(repo, 'bad.txt'), `ok\nPrefix ${terms[1]} suffix\n${terms[0].toUpperCase()}\n`)
    const result = await json(['privacy', 'scan-text', '--file', 'bad.txt', '--label', 'title'])
    expect(result.exitCode).toBe(1)
    expect(result.body.data.findings).toEqual([
      { kind: 'term', where: 'title', line: 2, denylistLine: 4 },
      { kind: 'term', where: 'title', line: 3, denylistLine: 3 },
    ])
    for (const term of terms) expect(result.all.toLowerCase()).not.toContain(term)
  })
  it('flags a secret from stdin through the real executable and never prints it', () => {
    const secret = fakeSecret()
    const result = spawnSync(bin, ['privacy', 'scan-text', '--json'], {
      input: `token ${secret}\n`,
      encoding: 'utf8',
      env: { ...process.env, ...env },
    })
    expect(result.status).toBe(1)
    const body = parseEnvelope(result.stdout)
    expect(dig(body.data, 'findings', '0')).toMatchObject({ kind: 'secret', where: 'text', line: 1 })
    expect(result.stdout + result.stderr).not.toContain(secret)
    expect(
      spawnSync(bin, ['privacy', 'scan-text'], { input: 'fine\n', encoding: 'utf8', env: { ...process.env, ...env } })
        .status,
    ).toBe(0)
  })
  it('fails closed when gitleaks is missing, even secrets-only', async () => {
    await mkdir(join(dir, 'only-git'))
    await symlink(execFileSync('which', ['git'], { encoding: 'utf8' }).trim(), join(dir, 'only-git/git'))
    env.PATH = join(dir, 'only-git')
    await writeFile(join(repo, 'ok.txt'), 'clean\n')
    for (const extra of [[], ['--secrets-only']]) {
      const result = await json(['privacy', 'scan-text', '--file', 'ok.txt', ...extra])
      expect(result.exitCode).toBe(1)
      expect(result.body.errors.join()).toContain('gitleaks not found')
    }
  })
})

describe.skipIf(!hasGitleaks)('scan-staged', () => {
  it('passes a clean staged change and ignores unstaged terms', async () => {
    await writeFile(join(repo, 'a.txt'), 'fine\n')
    git('add', 'a.txt')
    await writeFile(join(repo, 'unstaged.txt'), `${terms[0]}\n`)
    expect((await invoke(['privacy', 'scan-staged'])).exitCode).toBe(0)
  })
  it('flags a term in an added line with file, line and denylist line only', async () => {
    await writeFile(join(repo, 'a.txt'), `one\ntwo ${terms[1]}\n`)
    git('add', 'a.txt')
    const result = await json(['privacy', 'scan-staged'])
    expect(result.exitCode).toBe(1)
    expect(result.body.data.findings).toEqual([
      { kind: 'term', where: 'diff', file: 'a.txt', line: 2, denylistLine: 4 },
    ])
    for (const term of terms) expect(result.all.toLowerCase()).not.toContain(term)
  })
  it('redacts file paths that contain a term', async () => {
    await writeFile(join(repo, `${terms[0]}.txt`), 'x\n')
    git('add', '.')
    const result = await json(['privacy', 'scan-staged'])
    expect(result.exitCode).toBe(1)
    expect(result.body.data.findings).toContainEqual({ kind: 'term', where: 'path', denylistLine: 3 })
    expect(result.all.toLowerCase()).not.toContain(terms[0])
  })
  it('ignores removed lines (removing a term is fine)', async () => {
    await commit({ 'r.txt': `${terms[0]}\n` }, 'seed') // seeded directly, scanned only on removal
    await writeFile(join(repo, 'r.txt'), 'gone\n')
    git('add', 'r.txt')
    expect((await invoke(['privacy', 'scan-staged'])).exitCode).toBe(0)
  })
  it('scans the commit message file for terms and secrets', async () => {
    await writeFile(join(repo, 'a.txt'), 'fine\n')
    git('add', 'a.txt')
    await writeFile(join(repo, 'MSG'), `feat: ok\n\nmentions ${terms[0]}\n`)
    const term = await json(['privacy', 'scan-staged', '--message-file', 'MSG'])
    expect(term.body.data.findings).toEqual([{ kind: 'term', where: 'message', line: 3, denylistLine: 3 }])
    const secret = fakeSecret()
    await writeFile(join(repo, 'MSG'), `leak ${secret}\n`)
    const leak = await json(['privacy', 'scan-staged', '--message-file', 'MSG'])
    expect(leak.exitCode).toBe(1)
    expect(leak.all).not.toContain(secret)
    expect((await invoke(['privacy', 'scan-staged', '--message-file', 'missing'])).exitCode).toBe(1)
  })
  it('flags a staged secret by file and line, never echoing it', async () => {
    const secret = fakeSecret()
    await writeFile(join(repo, 'cfg.txt'), `a\nkey=${secret}\n`)
    git('add', 'cfg.txt')
    const result = await json(['privacy', 'scan-staged', '--secrets-only'])
    expect(result.exitCode).toBe(1)
    expect(result.body.data.findings[0]).toMatchObject({ kind: 'secret', where: 'diff', file: 'cfg.txt', line: 2 })
    expect(result.all).not.toContain(secret)
  })
})

describe.skipIf(!hasGitleaks)('scan-history', () => {
  it('passes clean history', async () => {
    await commit({ 'a.txt': 'x\n' })
    expect((await invoke(['privacy', 'scan-history'])).exitCode).toBe(0)
  })
  it('finds a term committed then removed, reporting commit, file and denylist line', async () => {
    const sha = await commit({ 'dir/a.txt': `x\n${terms[0]}\n` })
    await commit({ 'dir/a.txt': 'x\n' })
    const result = await json(['privacy', 'scan-history'])
    expect(result.exitCode).toBe(1)
    expect(result.body.data.findings).toEqual([
      { kind: 'term', where: 'diff', file: 'dir/a.txt', commit: sha, line: 2, denylistLine: 3 },
    ])
    expect(result.all.toLowerCase()).not.toContain(terms[0])
  })
  it('finds terms in commit messages, author identities and on other branches', async () => {
    const sha = await commit({ 'm.txt': 'x\n' }, `subject\n\nbody ${terms[1]}`)
    git('branch', 'side')
    git('reset', '-q', '--hard', 'HEAD~1')
    const result = await json(['privacy', 'scan-history'])
    expect(result.body.data.findings).toContainEqual({
      kind: 'term',
      where: 'message',
      commit: sha,
      line: 3,
      denylistLine: 4,
    })
    git('-c', `user.email=${terms[0]}@example.test`, 'commit', '-q', '--allow-empty', '-m', 'who')
    const author = (await json(['privacy', 'scan-history'])).body.data.findings
    expect(author.some(f => f['where'] === 'author')).toBe(true)
  })
  it('finds a historic secret that was later removed, and accepts a PATH argument', async () => {
    const secret = fakeSecret()
    const sha = await commit({ 'k.txt': `key=${secret}\n` })
    await commit({ 'k.txt': 'removed\n' })
    const result = await json(['privacy', 'scan-history', repo, '--secrets-only'])
    expect(result.exitCode).toBe(1)
    expect(result.body.data.findings[0]).toMatchObject({ kind: 'secret', file: 'k.txt', commit: sha })
    expect(result.all).not.toContain(secret)
    expect((await invoke(['privacy', 'scan-history', join(dir, 'nope')])).exitCode).toBe(1)
  })
})

describe('usage and contract', () => {
  it.each([
    [[]],
    [['bogus']],
    [['scan-text', '--wat']],
    [['scan-staged', '--file', 'x']],
    [['install-hook', '--secrets-only']],
    [['scan-text', 'extra']],
    [['scan-history', 'a', 'b']],
    [['scan-text', '--label', '../x']],
  ])('exits 2 for %j', async args => {
    const result = await json(['privacy', ...args])
    expect(result.exitCode).toBe(2)
    expect(Object.keys(result.body)).toEqual(['ok', 'command', 'data', 'errors'])
  })
})

describe.skipIf(!hasGitleaks)('install-hook', () => {
  const commitWith = (...args: string[]) =>
    spawnSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.test', 'commit', '-q', ...args], {
      cwd: repo,
      encoding: 'utf8',
      env: { ...process.env, ...env, PATH: `${join(dir, 'shim')}:${String(process.env.PATH)}` },
    })
  beforeEach(async () => {
    await mkdir(join(dir, 'shim'))
    await writeFile(join(dir, 'shim/sdlc'), `#!/bin/sh\nexec ${JSON.stringify(bin)} "$@"\n`, { mode: 0o755 })
  })

  it('installs executable pre-commit and commit-msg hooks that block and allow', { timeout: 30_000 }, async () => {
    const result = await json(['privacy', 'install-hook'])
    expect(result.exitCode).toBe(0)
    expect(result.body.data.installed).toEqual(['pre-commit', 'commit-msg'])
    for (const name of ['pre-commit', 'commit-msg']) {
      expect(await readFile(join(repo, '.git/hooks', name), 'utf8')).toContain('sdlc privacy scan-staged')
    }
    await writeFile(join(repo, 'ok.txt'), 'fine\n')
    git('add', 'ok.txt')
    expect(commitWith('-m', 'feat: clean').status).toBe(0)
    await writeFile(join(repo, 'bad.txt'), `${terms[0]}\n`)
    git('add', 'bad.txt')
    const blocked = commitWith('-m', 'feat: x')
    expect(blocked.status).not.toBe(0)
    expect(blocked.stdout + blocked.stderr).not.toContain(terms[0])
    git('reset', '-q')
    await rm(join(repo, 'bad.txt'))
    await writeFile(join(repo, 'ok2.txt'), 'fine\n')
    git('add', 'ok2.txt')
    expect(commitWith('-m', `mentions ${terms[1]}`).status).not.toBe(0)
  })
  it('hook fails closed when sdlc is not on PATH', async () => {
    await invoke(['privacy', 'install-hook'])
    await writeFile(join(repo, 'ok.txt'), 'fine\n')
    git('add', 'ok.txt')
    const stripped = spawnSync('git', ['commit', '-qm', 'x'], {
      cwd: repo,
      encoding: 'utf8',
      env: {
        ...process.env,
        ...env,
        PATH:
          execFileSync('dirname', [execFileSync('which', ['git'], { encoding: 'utf8' }).trim()], {
            encoding: 'utf8',
          }).trim() + ':/usr/bin:/bin',
      },
    })
    expect(stripped.status).not.toBe(0)
  })
  it('is idempotent, refuses to clobber foreign hooks, and --force replaces', async () => {
    expect((await invoke(['privacy', 'install-hook'])).exitCode).toBe(0)
    expect((await invoke(['privacy', 'install-hook'])).exitCode).toBe(0)
    await writeFile(join(repo, '.git/hooks/commit-msg'), '#!/bin/sh\necho custom\n', { mode: 0o755 })
    const refused = await invoke(['privacy', 'install-hook'])
    expect(refused.exitCode).toBe(1)
    expect(await readFile(join(repo, '.git/hooks/commit-msg'), 'utf8')).toContain('custom')
    expect((await invoke(['privacy', 'install-hook', '--force'])).exitCode).toBe(0)
    expect(await readFile(join(repo, '.git/hooks/commit-msg'), 'utf8')).toContain('sdlc privacy')
  })
  it('exits 1 outside a git repository', async () => {
    const result = await invoke(['privacy', 'install-hook'], { cwd: dir })
    expect(result.exitCode).toBe(1)
  })
})

describe.skipIf(!hasGitleaks)('sdlc pr refuses before anything is pushed or sent', () => {
  async function openPr(input: { title?: string; body?: string } = {}) {
    await mkdir(join(repo, '.github'), { recursive: true })
    await writeFile(join(repo, '.github/pull_request_template.md'), input.body ?? '## Summary\n')
    git('checkout', '-q', '-b', 'feature/x')
    await commit({ 'f.txt': 'ok\n' }, input.title ?? 'feat: safe title')
    const calls: string[] = []
    const gitSync = (args: string[]): string => {
      calls.push(args[0] ?? '')
      if (args[0] === 'remote') return 'git@github.com:owner/repo.git'
      if (args[0] === 'symbolic-ref') return 'feature/x'
      if (args[0] === 'log') return input.title ?? 'feat: safe title'
      if (args[0] === 'rev-parse') throw new Error('no remote ref') // forces whole-HEAD scan
      return ''
    }
    const gitStub = vi.fn(
      (args: string[]) =>
        new Promise<string>(resolve => {
          resolve(gitSync(args))
        }),
    )
    const fetchImpl = vi.fn((url: string | URL | Request, options?: RequestInit) => {
      const target = new URL(url instanceof Request ? url.url : url)
      calls.push(`${options?.method ?? 'GET'} ${target.pathname}`)
      return Promise.resolve(
        new Response(JSON.stringify(target.pathname === '/repos/owner/repo' ? { default_branch: 'main' } : []), {
          status: 200,
        }),
      )
    })
    const result = await runPr(
      ['open', '--ticket', 'JAM-335', '--reqs', 'REQ-TOOLS-05', ...(input.title ? ['--title', input.title] : [])],
      { cwd: repo, env: { ...env, GH_TOKEN: 'stub-token' }, json: true, stdout: () => {}, stderr: () => {} },
      { git: gitStub, fetchImpl },
    )
    return { result, calls }
  }

  it('refuses a private term in the PR title; no push, no PR created', async () => {
    const { result, calls } = await openPr({ title: `feat: ${terms[0]} thing` })
    expect(result.exitCode).toBe(1)
    expect(result.errors.join()).toContain('privacy gate refused')
    expect(calls).not.toContain('push')
    expect(calls.filter(call => call.startsWith('POST'))).toEqual([])
    expect(JSON.stringify(result).toLowerCase()).not.toContain(terms[0])
  })
  it('refuses a private term in the PR body template', async () => {
    const { result, calls } = await openPr({ body: `## Summary\n${terms[1]}\n` })
    expect(result.exitCode).toBe(1)
    expect(result.data).toMatchObject({ findings: [{ where: 'body', denylistLine: 4 }] })
    expect(calls).not.toContain('push')
  })
  it('refuses a secret or term in a commit that would be pushed', async () => {
    const secret = fakeSecret()
    const { result, calls } = await openPr({ title: `fix ${terms[0]}` })
    expect(result.exitCode).toBe(1)
    expect(calls).not.toContain('push')
    await commit({ 's.txt': `k=${secret}\n` }, 'feat: more')
    const again = await runPr(
      ['open', '--ticket', 'JAM-335', '--reqs', 'REQ-TOOLS-05', '--title', 'feat: clean'],
      { cwd: repo, env: { ...env, GH_TOKEN: 'stub-token' }, json: true, stdout: () => {}, stderr: () => {} },
      {
        git: (args: string[]) =>
          Promise.resolve(
            args[0] === 'remote'
              ? 'git@github.com:owner/repo.git'
              : args[0] === 'symbolic-ref'
                ? 'feature/x'
                : args[0] === 'rev-parse'
                  ? (() => {
                      throw new Error('x')
                    })()
                  : '',
          ),
        fetchImpl: () => Promise.resolve(new Response(JSON.stringify({ default_branch: 'main' }))),
      },
    )
    expect(again.exitCode).toBe(1)
    expect(JSON.stringify(again)).not.toContain(secret)
  })
  it('fails closed when the denylist is missing', async () => {
    await rm(denylist)
    const { result, calls } = await openPr()
    expect(result.exitCode).toBe(1)
    expect(result.errors.join()).toContain('denylist')
    expect(calls).not.toContain('push')
  })
  it('proceeds to push and PR creation when everything is clean', async () => {
    const { calls } = await openPr()
    expect(calls).toContain('push')
  })
})

describe('REQ-TOOLS-05 workflow wiring', () => {
  it('gate checks out full history and the image build installs pinned gitleaks', async () => {
    const gate = await readFile(join(root, '.github/workflows/gate.yml'), 'utf8')
    expect(gate).toContain('fetch-depth: 0')
    const dockerfile = await readFile(join(root, 'image/Dockerfile'), 'utf8')
    expect(dockerfile).toContain('install-gitleaks.mjs')
    const installer = await readFile(join(root, 'image/install-gitleaks.mjs'), 'utf8')
    expect(installer).toMatch(/[0-9a-f]{64}/)
  })
})
