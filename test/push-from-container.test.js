import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { publish } from '../src/commands/push-from-container.js'
import { denylistPath } from '../src/lib/privacy.js'
import { renderBody } from '../src/commands/pr.js'

const id = 'b'.repeat(64)
const BODY = ['--summary', 'Adds a real change description for the publish helper tests.', '--verification', 'Ran `npm test`, exit 0, 12 files passed.', '--risks', 'None: test fixture text only']
function fixture(fail) {
  const execute = vi.fn(async (_command, args, _input) => {
    if (args[0] === 'bundle') await writeFile(args[2], Buffer.from([0, 255, 1, 128]))
    if (args[0] === 'log') return 'feat: publish (JAM-351)'
    if (args[0] === 'remote') return 'https://github.com/JamesMillerBlog/agent-tools.git\n'
    if (args.includes('create') && args.includes('recipe')) return JSON.stringify({ userData: { containerId: id }, connection: { projectRoot: '/work/agent-tools' } })
    if (args.includes(fail)) throw new Error('synthetic failure')
    if (args.includes('pr') && args.includes('open')) return JSON.stringify({ ok: true, data: { url: 'https://github.com/JamesMillerBlog/agent-tools/pull/123' } })
    return ''
  })
  return execute
}
describe('CP1 container publication', () => {
  it('uses authoritative tmpfs path in container and host default otherwise', () => {
    expect(denylistPath({ HOME: '/home/agent', SDLC_PRIVATE_TERMS: '/run/sdlc/private-terms' })).toBe('/run/sdlc/private-terms')
    expect(denylistPath({ HOME: '/host' })).toBe('/host/.config/sdlc/private-terms')
    expect(denylistPath({ SDLC_PRIVATE_TERMS: '/override' })).toBe('/override')
  })
  it('renders actual repository template with marker, ticket and REQs', async () => {
    const template = await readFile(new URL('../.github/pull_request_template.md', import.meta.url), 'utf8')
    const body = renderBody(template, 'JAM-351', ['REQ-CONT-01'], [])
    expect(body.startsWith('<!-- sdlc:pr v1 -->')).toBe(true)
    expect(body).toContain('[JAM-351](https://linear.app/issue/JAM-351)')
    expect(body).toContain('REQs: REQ-CONT-01')
    expect(body).toContain('## Verification')
  })
  it('transfers binary bundle over stdin, opens via container CLI and destroys', async () => {
    const execute = fixture()
    expect(await publish(['topic', ...BODY, '--title', 'CP1'], { execute, env: {} })).toBe('https://github.com/JamesMillerBlog/agent-tools/pull/123')
    const calls = execute.mock.calls
    const transfer = calls.find(([, args]) => args.includes('umask 077; cat > /tmp/sdlc-publish.bundle'))
    expect(transfer[0]).toBe('docker')
    expect(transfer[2]).toEqual(Buffer.from([0, 255, 1, 128]))
    expect(calls.some(([, args]) => args.includes('pr') && args.includes('open') && args.includes(id))).toBe(true)
    expect(calls.at(-1)[1]).toContain('destroy')
    expect(calls.some(([command, args]) => command === 'git' && args.includes('push'))).toBe(false)
    expect(JSON.stringify(calls)).not.toMatch(/--mount|--volume/)
  })
  it('forwards an exact head lease only to the container and rejects malformed leases before work', async () => {
    const execute = fixture()
    const lease = 'c'.repeat(40)
    await publish(['topic', ...BODY, '--lease', lease], { execute, env: {} })
    const open = execute.mock.calls.find(([, args]) => args.includes('pr') && args.includes('open'))
    expect(open[0]).toBe('docker')
    expect(open[1]).toEqual(expect.arrayContaining(['--lease', lease]))
    expect(execute.mock.calls.some(([command, args]) => command === 'git' && args.includes('push'))).toBe(false)
    const invalid = fixture()
    await expect(publish(['topic', ...BODY, '--lease', 'refs/heads/main'], { execute: invalid, env: {} })).rejects.toThrow('40-character remote head')
    expect(invalid).not.toHaveBeenCalled()
  })
  it('transfers repeated proofs through stdin and passes private paths to container PR CLI', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'sdlc-publish-proof-'))
    try {
      const proof = join(dir, 'proof.md')
      await writeFile(proof, 'Mechanics only; model unproven.\n')
      const execute = fixture()
      await publish(['topic', ...BODY, '--proof', proof, '--proof', proof], { execute, env: {} })
      const transfers = execute.mock.calls.filter(([, args]) => args.includes('write-proof'))
      expect(transfers).toHaveLength(2)
      expect(transfers[0][2].toString()).toBe('Mechanics only; model unproven.\n')
      expect(transfers[0][1]).toContain('/tmp/sdlc-proof-0.md')
      const open = execute.mock.calls.find(([, args]) => args.includes('pr') && args.includes('open'))
      expect(open[1]).toEqual(expect.arrayContaining(['--proof', '/tmp/sdlc-proof-0.md', '/tmp/sdlc-proof-1.md']))
      expect(JSON.stringify(open[1])).not.toContain(proof)
    } finally { await rm(dir, { recursive: true, force: true }) }
  })
  it('preserves .json extension for machine proof records and uses .md for other proofs', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'sdlc-publish-proof-ext-'))
    try {
      const record = join(dir, 'req-1.json')
      const upper = join(dir, 'UPPER.JSON')
      const fake = join(dir, 'fake.json.md')
      const mdJson = join(dir, 'record.md.json')
      const note = join(dir, 'notes.txt')
      const weird = join(dir, 'weird.bin;rm')
      await writeFile(record, '{"v":1}\n')
      await writeFile(upper, '{"v":1}\n')
      await writeFile(fake, 'Not a json record.\n')
      await writeFile(mdJson, '{"v":1}\n')
      await writeFile(note, 'Human note.\n')
      await writeFile(weird, 'Fallback to md.\n')
      const execute = fixture()
      await publish(['topic', ...BODY, '--proof', record, '--proof', upper, '--proof', fake, '--proof', mdJson, '--proof', note, '--proof', weird], { execute, env: {} })
      const transfers = execute.mock.calls.filter(([, args]) => args.includes('write-proof'))
      expect(transfers).toHaveLength(6)
      expect(transfers[0][1].at(-1)).toBe('/tmp/sdlc-proof-0.json')
      expect(transfers[1][1].at(-1)).toBe('/tmp/sdlc-proof-1.json')
      expect(transfers[2][1].at(-1)).toBe('/tmp/sdlc-proof-2.md')
      expect(transfers[3][1].at(-1)).toBe('/tmp/sdlc-proof-3.json')
      expect(transfers[4][1].at(-1)).toBe('/tmp/sdlc-proof-4.md')
      expect(transfers[5][1].at(-1)).toBe('/tmp/sdlc-proof-5.md')
      const open = execute.mock.calls.find(([, args]) => args.includes('pr') && args.includes('open'))
      expect(open[1]).toEqual(expect.arrayContaining([
        '--proof', '/tmp/sdlc-proof-0.json',
        '--proof', '/tmp/sdlc-proof-1.json',
        '--proof', '/tmp/sdlc-proof-2.md',
        '--proof', '/tmp/sdlc-proof-3.json',
        '--proof', '/tmp/sdlc-proof-4.md',
        '--proof', '/tmp/sdlc-proof-5.md',
      ]))
      expect(JSON.stringify(open[1])).not.toContain(dir)
    } finally { await rm(dir, { recursive: true, force: true }) }
  })
  it('forwards the PR body sections to pr open and refuses empty ones before any work', async () => {
    const execute = fixture()
    await publish(['topic', ...BODY], { execute, env: {} })
    const open = execute.mock.calls.find(([, args]) => args.includes('pr') && args.includes('open'))
    expect(open[1]).toEqual(expect.arrayContaining(['--summary', BODY[1], '--verification', BODY[3], '--risks', BODY[5]]))
    const empty = fixture()
    await expect(publish(['topic', '--summary', 'TBD', '--verification', 'None', '--risks', ' '], { execute: empty, env: {} })).rejects.toThrow(/Summary.*placeholder.*Verification/s)
    await expect(publish(['topic'], { execute: empty, env: {} })).rejects.toThrow(/Summary: not provided/)
    expect(empty).not.toHaveBeenCalled()
  })
  it('reads sections from --body-file', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'sdlc-bodyfile-'))
    try {
      const file = join(dir, 'body.md')
      await writeFile(file, `## Summary\n\n${BODY[1]}\n\n## Verification\n\n${BODY[3]}\n\n## Risks\n\n${BODY[5]}\n`)
      const execute = fixture()
      await publish(['topic', '--body-file', file], { execute, env: {} })
      const open = execute.mock.calls.find(([, args]) => args.includes('pr') && args.includes('open'))
      expect(open[1]).toEqual(expect.arrayContaining(['--summary', BODY[1], '--risks', BODY[5]]))
    } finally { await rm(dir, { recursive: true, force: true }) }
  })
  it('rejects missing proof files before recipe or git work', async () => {
    const execute = fixture()
    await expect(publish(['topic', ...BODY, '--proof', '/missing/sdlc-proof'], { execute, env: {} })).rejects.toThrow()
    expect(execute).not.toHaveBeenCalled()
  })
  it('accepts explicit digest lock override and rejects malformed locks before creating', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'sdlc-lock-test-'))
    const lock = join(dir, 'image.lock')
    try {
      await writeFile(lock, `digest: sha256:${'a'.repeat(64)}\n`)
      expect(await publish(['topic', ...BODY, '--image-lock', lock], { execute: fixture(), env: {} })).toContain('/pull/123')
      await writeFile(lock, 'digest: latest\n')
      const execute = fixture()
      await expect(publish(['topic', ...BODY, '--image-lock', lock], { execute, env: {} })).rejects.toThrow('published sha256')
      expect(execute).not.toHaveBeenCalled()
    } finally { await rm(dir, { recursive: true, force: true }) }
  })
  it('fails if container cleanup fails, never reporting success', async () => {
    const execute = fixture('destroy')
    await expect(publish(['topic', ...BODY], { execute, env: {} })).rejects.toThrow('synthetic failure')
  })
  it('requires unambiguous ticket before creating a container', async () => {
    const execute = fixture()
    await expect(publish(['JAM-347-change', ...BODY], { execute, env: {} })).rejects.toThrow('exactly one JAM ticket')
    expect(execute.mock.calls.some(([, args]) => args.includes('recipe'))).toBe(false)
  })
  it.each(['fetch', 'checkout', 'open', 'create'])('destroys instance when %s fails', async fail => {
    const execute = fixture(fail)
    // create failure occurs before a container ID is returned, still destroy instance.
    if (fail === 'create') execute.mockImplementation(async (_command, args) => {
      if (args[0] === 'bundle') await writeFile(args[2], 'fixture')
      if (args[0] === 'log') return 'JAM-351'
      if (args[0] === 'remote') return 'https://github.com/JamesMillerBlog/agent-tools.git'
      if (args.includes('recipe') && args.includes('create')) throw new Error('synthetic failure')
      return ''
    })
    await expect(publish(['topic', ...BODY], { execute, env: {} })).rejects.toThrow('synthetic failure')
    expect(execute.mock.calls.at(-1)[1]).toContain('destroy')
  })
  it.each([[], ['main'], ['topic', '--bogus', 'x']])('rejects invalid input without recipe creation: %j', async (...args) => {
    const execute = fixture()
    await expect(publish(args, { execute, env: {} })).rejects.toThrow()
    expect(execute.mock.calls.some(([, argv]) => argv.includes('recipe'))).toBe(false)
  })
})
