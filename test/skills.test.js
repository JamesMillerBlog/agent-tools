// @ts-check
import { lstat, mkdir, mkdtemp, readFile, readlink, rm, symlink, writeFile } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { checkFrontmatter, parseManifest, run } from '../src/commands/skills.js'

const repo = fileURLToPath(new URL('../', import.meta.url))
/** @type {string} */ let tmp
/** @type {string} */ let root
/** @type {string} */ let home

const skill = (/** @type {string} */ name) => `---\nname: ${name}\ndescription: 'Does ${name}.'\n---\n\n# ${name}\n`
async function put(/** @type {string} */ path, /** @type {string} */ text) {
  await mkdir(join(path, '..'), { recursive: true })
  await writeFile(path, text)
}
const manifest = (/** @type {string} */ skills) => `agents:\n  a1: {dir: ~/agent1/skills, skills: [${skills}]}\n  a2: {dir: ~/agent2/skills, skills: []}\n`
const link = (/** @type {string[]} */ args) => run(['link', '--root', root, ...args], { json: false, cwd: root, env: { HOME: home }, stdout() {}, stderr() {} })

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), 'sdlc-skills-'))
  root = join(tmp, 'checkout')
  home = join(tmp, 'home')
  await put(join(root, 'skills/worker/one/SKILL.md'), skill('one'))
  await put(join(root, 'skills/shared/two/SKILL.md'), skill('two'))
  await put(join(root, 'skills/manifest.yaml'), manifest('worker/one, shared/two'))
  await mkdir(home, { recursive: true })
})
afterEach(async () => { await rm(tmp, { recursive: true, force: true }) })

describe('REQ-SKILLS-01 manifest and frontmatter', () => {
  it('parses agents, expands ~ and rejects unknown lines and duplicates', () => {
    expect(parseManifest(manifest('worker/one'), '/h')).toEqual([
      { id: 'a1', dir: '/h/agent1/skills', skills: ['worker/one'] },
      { id: 'a2', dir: '/h/agent2/skills', skills: [] }])
    expect(parseManifest('agents:\n  b: {dir: $ORCA_HOME/bots/b/skills, skills: []}\n', '/h')[0].dir).toBe(join('/h', '.orca', 'bots', 'b', 'skills'))
    expect(() => parseManifest('agents:\n  x: nope\n', '/h')).toThrow(/not understood/)
    expect(() => parseManifest('agents:\n  a: {dir: ~/x, skills: [w/o, s/o]}\n', '/h')).toThrow(/duplicate skill/)
    expect(() => parseManifest('agents:\n  a: {dir: rel, skills: []}\n', '/h')).toThrow(/absolute/)
  })

  it('requires name and description frontmatter', () => {
    expect(checkFrontmatter(skill('ok'))).toBeNull()
    expect(checkFrontmatter('# no frontmatter')).toMatch(/no frontmatter/)
    expect(checkFrontmatter('---\ndescription: x\n---\n')).toMatch(/name/)
    expect(checkFrontmatter('---\nname: Bad_Name\ndescription: x\n---\n')).toMatch(/name/)
    expect(checkFrontmatter('---\nname: ok\n---\n')).toMatch(/description/)
  })

  it('the repo manifest only names skills that exist with valid frontmatter', async () => {
    const result = await run(['link', '--check', '--root', repo, '--agent', 'bot-patricia-clancey'], { json: false, cwd: repo, env: { HOME: home }, stdout() {}, stderr() {} })
    expect(result.exitCode).toBe(0)
    const all = spawnSync(join(repo, 'bin/sdlc'), ['skills', 'link', '--check', '--json'], { encoding: 'utf8', env: { ...process.env, HOME: home } })
    // Links are absent in the temp HOME, so check exits 1, but no problem may be about the skill sources.
    expect(all.stdout).not.toMatch(/missing or no SKILL\.md|frontmatter/)
  })
})

describe('REQ-SKILLS-02 sdlc skills link', () => {
  it('links per agent, records a registry and is idempotent', async () => {
    const first = await link([])
    expect(first.exitCode).toBe(0)
    const dest = join(home, 'agent1/skills/one')
    expect(await readlink(dest)).toBe(join(root, 'skills/worker/one'))
    expect(await readFile(join(home, 'agent1/skills/.agent-tools-links'), 'utf8')).toBe('one\ntwo\n')
    await expect(lstat(join(home, 'agent2'))).rejects.toThrow()
    const again = await link([])
    expect((/** @type {{actions: string[]}} */ (again.data)).actions).toEqual([])
    expect((await link(['--check'])).exitCode).toBe(0)
  })

  it('check reports missing; repair fixes dangling, replaced and stale; foreign links stay', async () => {
    expect((await link(['--check'])).exitCode).toBe(1)
    await link([])
    await put(join(root, 'skills/manifest.yaml'), manifest('worker/one'))
    const skills = join(home, 'agent1/skills')
    await symlink('/elsewhere', join(skills, 'orca-cli'))
    await rm(join(skills, 'one'))
    await symlink(join(tmp, 'gone'), join(skills, 'one'))
    const check = await link(['--check'])
    expect(check.errors.join('\n')).toMatch(/one: replaced/)
    expect(check.errors.join('\n')).toMatch(/two: stale/)
    expect((await link(['--repair'])).exitCode).toBe(0)
    expect(await readlink(join(skills, 'one'))).toBe(join(root, 'skills/worker/one'))
    await expect(lstat(join(skills, 'two'))).rejects.toThrow()
    expect(await readlink(join(skills, 'orca-cli'))).toBe('/elsewhere')
    expect(await readFile(join(skills, '.agent-tools-links'), 'utf8')).toBe('one\n')
  })

  it('refuses a real directory unless --adopt, which backs it up first', async () => {
    const real = join(home, 'agent1/skills/one')
    await put(join(real, 'SKILL.md'), 'hand made')
    const refused = await link([])
    expect(refused.exitCode).toBe(1)
    expect(refused.errors.join('\n')).toMatch(/--adopt/)
    expect(await readFile(join(real, 'SKILL.md'), 'utf8')).toBe('hand made')
    expect((await link(['--adopt'])).exitCode).toBe(0)
    expect((await lstat(real)).isSymbolicLink()).toBe(true)
    const backups = spawnSync('ls', [join(home, 'agent1/skills/.pre-link-backup')], { encoding: 'utf8' }).stdout
    expect(backups).toMatch(/^one-/)
  })

  it('never links a skill with bad frontmatter', async () => {
    await put(join(root, 'skills/worker/one/SKILL.md'), '# nothing')
    const result = await link([])
    expect(result.exitCode).toBe(1)
    await expect(lstat(join(home, 'agent1/skills/one'))).rejects.toThrow()
  })

  it('rejects bad usage', async () => {
    expect((await link(['--check', '--repair'])).exitCode).toBe(2)
    expect((await link(['--agent', 'nope'])).exitCode).toBe(2)
    expect((await run([], { json: false, cwd: root, env: {}, stdout() {}, stderr() {} })).exitCode).toBe(2)
  })
})

describe('REQ-SKILLS-03 bin/sync-main.sh', () => {
  /** @param {string[]} args @param {string} cwd */
  const git = (args, cwd) => {
    const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'init.defaultBranch=main', ...args], { cwd, encoding: 'utf8' })
    expect(r.status, r.stderr).toBe(0)
    return r.stdout.trim()
  }

  it('fast-forwards, runs link --repair, always exits 1, and records failures', async () => {
    const origin = join(tmp, 'origin')
    const clone = join(tmp, 'clone')
    await mkdir(origin, { recursive: true })
    git(['init', '-q'], origin)
    await put(join(origin, 'bin/sync-main.sh'), await readFile(join(repo, 'bin/sync-main.sh'), 'utf8'))
    await put(join(origin, 'bin/sdlc'), '#!/bin/sh\necho "$@" >> "$(dirname "$0")/../.link-calls"\n')
    spawnSync('chmod', ['+x', join(origin, 'bin/sync-main.sh'), join(origin, 'bin/sdlc')])
    git(['add', '-A'], origin)
    git(['commit', '-qm', 'one'], origin)
    git(['clone', '-q', origin, clone], tmp)
    const sync = () => spawnSync(join(clone, 'bin/sync-main.sh'), { encoding: 'utf8', env: { ...process.env, HOME: home } })

    await put(join(origin, 'new.txt'), 'x')
    git(['add', '-A'], origin)
    git(['commit', '-qm', 'two'], origin)
    expect(sync().status).toBe(1)
    expect(git(['rev-parse', 'HEAD'], clone)).toBe(git(['rev-parse', 'HEAD'], origin))
    expect(await readFile(join(clone, '.link-calls'), 'utf8')).toBe('skills link --repair\n')
    await expect(lstat(join(clone, '.sync-error'))).rejects.toThrow()
    expect(await readFile(join(clone, '.sync-status'), 'utf8')).toContain(git(['rev-parse', 'HEAD'], clone))

    // Diverged clone: never reset, error recorded, still exit 1.
    await put(join(clone, 'local.txt'), 'y')
    git(['add', '-A'], clone)
    git(['commit', '-qm', 'local'], clone)
    await put(join(origin, 'other.txt'), 'z')
    git(['add', '-A'], origin)
    git(['commit', '-qm', 'three'], origin)
    const before = git(['rev-parse', 'HEAD'], clone)
    expect(sync().status).toBe(1)
    expect(git(['rev-parse', 'HEAD'], clone)).toBe(before)
    expect(await readFile(join(clone, '.sync-error'), 'utf8')).toMatch(/diverged/)
  })
})
