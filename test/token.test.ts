import { EventEmitter } from 'node:events'
import { generateKeyPairSync, verify } from 'node:crypto'
import { access, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import type { spawn } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runCli } from '../src/cli.ts'
import type { CommandContext } from '../src/cli.ts'
import { dig, entriesOf } from '../src/lib/json.ts'
import { parseJson } from './helpers/json.ts'
import { required } from './helpers/required.ts'
import {
  appManifest,
  assertAllowedRepo,
  createAppJwt,
  keychainPem,
  mintInstallationToken,
  openAppManifest,
  PERMISSIONS,
  run,
  runProcess,
  storeKey,
} from '../src/commands/token.ts'

// Ephemeral test key only. No private key fixtures or real credentials on disk.
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
const now = Date.parse('2030-01-01T00:00:00Z')
const fakeToken = 'test-only-installation-credential'
const expectedPermissions = {
  contents: 'write',
  pull_requests: 'write',
  metadata: 'read',
  checks: 'read',
  statuses: 'read',
  actions: 'read',
}
const fixture = async (name: string): Promise<Record<string, unknown>> =>
  Object.fromEntries(
    entriesOf(parseJson(await readFile(new URL(`./fixtures/github/app-${name}.json`, import.meta.url), 'utf8'))),
  )

function bodyText(init?: RequestInit): string {
  const body = init?.body
  if (typeof body !== 'string') throw new Error('Expected a string request body')
  return body
}
let directory = ''
let env = { HOME: '', XDG_CONFIG_HOME: '' }
let stdout = { write: vi.fn() }
let context = { env, json: true, stdout: stdout.write }

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'sdlc-token-test-'))
  env = { HOME: directory, XDG_CONFIG_HOME: join(directory, 'config') }
  stdout = { write: vi.fn() }
  context = { env, json: true, stdout: stdout.write }
})
afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
})
const configFile = () => join(env.XDG_CONFIG_HOME, 'sdlc/config.json')
async function configure() {
  return run(['configure', '--app-id', '123', '--installation-id', '456'], context)
}
async function allowRepos(repos: unknown) {
  const current = Object.fromEntries(entriesOf(parseJson(await readFile(configFile(), 'utf8').catch(() => '{}'))))
  await mkdir(join(env.XDG_CONFIG_HOME, 'sdlc'), { recursive: true })
  await writeFile(configFile(), JSON.stringify(repos === undefined ? current : { ...current, allowed_repos: repos }))
}
async function mintReady() {
  await configure()
  await allowRepos(['JamesMillerBlog/blog', 'JamesMillerBlog/agent-tools'])
}
async function mintDependencies(change = {}) {
  const installation = await fixture('installation')
  const response = { ...(await fixture('token')), token: fakeToken, ...change }
  const fetchImpl = vi.fn((_url: string | URL | Request, options?: RequestInit) =>
    Promise.resolve(new Response(JSON.stringify(options?.method === 'GET' ? installation : response), { status: 201 })),
  )
  return { fetchImpl, now: () => now, processRunner: vi.fn(() => Promise.resolve(pem)), platform: 'darwin' }
}

function browserContext(html: string) {
  const action = /action="([^"]+)"/.exec(html)?.[1] || ''
  const serialized = /name="manifest" value="([^"]+)"/.exec(html)?.[1] || ''
  const manifest = parseJson(
    serialized.replaceAll('&quot;', '"').replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&'),
  )
  const callback = new URL(String(dig(manifest, 'redirect_url')))
  callback.searchParams.set('state', new URL(action).searchParams.get('state') || '')
  callback.searchParams.set('code', 'test-code')
  return { callback, manifest, action }
}

// REQ-TOOLS-02 groundwork only: App permissions do not prohibit REST PR creation
// or merging. Shim, gate and server-side rules are separate S0/S3 work.
describe('REQ-TOOLS-02 worker App tooling; REQ-CONT-01/02 support', () => {
  it('exports exact six least-privilege permissions with no workflow/admin grants', async () => {
    expect(PERMISSIONS).toEqual(expectedPermissions)
    const result = await run(['app-manifest'], context)
    expect(result).toEqual({ data: { manifest: appManifest() }, errors: [], exitCode: 0 })
    const data = { manifest: appManifest() }
    expect(data.manifest.default_permissions).toEqual(expectedPermissions)
    expect(data.manifest.public).toBe(false)
    expect(data.manifest.hook_attributes.active).toBe(false)
    expect(stdout.write).not.toHaveBeenCalled()
  })

  it('REQ-SDLC-07 real router loads token module and owns JSON envelope', async () => {
    let output = ''
    const exitCode = await runCli(['token', 'app-manifest', '--json'], {
      env,
      stdout: text => {
        output += text
      },
    })
    expect(exitCode).toBe(0)
    expect(output.trim().split('\n')).toHaveLength(1)
    expect(JSON.parse(output)).toEqual({ ok: true, command: 'token', data: { manifest: appManifest() }, errors: [] })
  })

  it('REQ-SDLC-07 real router dynamically loads mint and returns usage envelope', async () => {
    let output = ''
    expect(
      await runCli(['token', 'mint', '--json'], {
        env,
        stdout: text => {
          output += text
        },
      }),
    ).toBe(2)
    expect(JSON.parse(output)).toEqual({
      ok: false,
      command: 'token',
      data: null,
      errors: ['mint requires --repo owner/repo (exactly one repository)'],
    })
  })

  it('REQ-SDLC-07 real router emits raw token only and rejects raw JSON with stubbed host services', async () => {
    await mintReady()
    const dependencies = await mintDependencies()
    let output = ''
    let errorOutput = ''
    const options: Parameters<typeof runCli>[1] = {
      env,
      stdout: text => {
        output += text
      },
      stderr: text => {
        errorOutput += text
      },
      loadCommand: () =>
        Promise.resolve({ run: (args: string[], ctx: CommandContext) => run(args, ctx, dependencies) }),
    }
    expect(await runCli(['token', 'mint', '--repo', 'JamesMillerBlog/blog', '--raw'], options)).toBe(0)
    expect(output === `${fakeToken}\n`).toBe(true)
    output = ''
    expect(await runCli(['token', 'mint', '--repo', 'JamesMillerBlog/blog', '--raw', '--json'], options)).toBe(2)
    expect(JSON.parse(output)).toEqual({
      ok: false,
      command: 'token',
      data: null,
      errors: ['--raw cannot be combined with --json'],
    })
    expect(errorOutput).toBe('')
  })

  it('configures atomically, preserves unrelated config and uses restricted mode', async () => {
    await mkdir(join(env.XDG_CONFIG_HOME, 'sdlc'), { recursive: true })
    await writeFile(configFile(), JSON.stringify({ image: 'keep-this' }))
    expect((await configure()).exitCode).toBe(0)
    expect(JSON.parse(await readFile(configFile(), 'utf8'))).toEqual({
      image: 'keep-this',
      app_id: '123',
      installation_id: '456',
    })
    expect((await stat(configFile())).mode & 0o777).toBe(0o600)
  })

  it.each(
    [
      [],
      ['nope'],
      ['app-manifest', '--raw'],
      ['configure', '--app-id', '0', '--installation-id', '456'],
      ['configure', '--app-id', '123'],
      ['configure', '--app-id', '123', '--app-id', '124'],
      ['mint'],
      ['mint', '--repo'],
      ['mint', '--repo', 'a/b', '--repo', 'a/c'],
      ['mint', '--repo', 'a/b', 'a/c'],
      ['mint', '--repo', 'a/b', '--raw'],
    ].map(args => [args]),
  )('SDLC-07 usage errors fail without reflecting input: %j', async args => {
    const result = await run(args, context)
    expect(result.exitCode).toBe(2)
    expect(result.data).toBeNull()
    expect(result.errors.length).toBe(1)
    expect(stdout.write).not.toHaveBeenCalled()
  })

  it.each(['blog', 'a/b/c', 'a/..', 'a/b c', 'a/b,c', 'https://github.com/a/b'])(
    'rejects ambiguous repo %s',
    async repo => {
      expect((await run(['mint', '--repo', repo], context)).exitCode).toBe(2)
    },
  )

  it.each(['JamesMillerBlog/welsh-app', 'JamesMillerBlog/blog-content', 'Other/blog'])(
    'refuses repo %s outside allowed_repos before Keychain or network',
    async repo => {
      await mintReady()
      const dependencies = await mintDependencies()
      const result = await run(['mint', '--repo', repo], context, dependencies)
      expect(result).toEqual({
        data: null,
        errors: [
          `Refusing to mint for ${repo}: not in allowed_repos; add only repos that pass sdlc setup-repo --check`,
        ],
        exitCode: 1,
      })
      expect(dependencies.processRunner).not.toHaveBeenCalled()
      expect(dependencies.fetchImpl).not.toHaveBeenCalled()
    },
  )

  it.each([[undefined], [[]], ['JamesMillerBlog/blog'], [[42]], [null]])(
    'fails closed when allowed_repos is missing, empty or malformed (%j)',
    async repos => {
      await configure()
      await allowRepos(repos)
      const dependencies = await mintDependencies()
      const result = await run(['mint', '--repo', 'JamesMillerBlog/blog'], context, dependencies)
      expect(result).toEqual({
        data: null,
        errors: ['Refusing to mint for JamesMillerBlog/blog: SDLC config has no allowed_repos list (fails closed)'],
        exitCode: 1,
      })
      expect(dependencies.processRunner).not.toHaveBeenCalled()
      expect(dependencies.fetchImpl).not.toHaveBeenCalled()
    },
  )

  it('matches allowed_repos case-insensitively and allows agent-tools', async () => {
    expect(() => {
      assertAllowedRepo('jamesmillerblog/BLOG', ['JamesMillerBlog/blog'])
    }).not.toThrow()
    await mintReady()
    const dependencies = await mintDependencies({ repositories: [{ full_name: 'JamesMillerBlog/agent-tools' }] })
    const result = await run(['mint', '--repo', 'JamesMillerBlog/agent-tools'], context, dependencies)
    expect(result.exitCode).toBe(0)
  })

  it('decodes the hex form Keychain prints for multiline PEM secrets', async () => {
    const hex = Buffer.from(pem).toString('hex')
    expect(keychainPem(`${hex}\n`)).toBe(pem)
    expect(keychainPem(`${pem}\n`)).toBe(pem.trim())
    await mintReady()
    const dependencies = await mintDependencies()
    dependencies.processRunner.mockResolvedValue(`${hex}\n`)
    expect((await run(['mint', '--repo', 'JamesMillerBlog/blog'], context, dependencies)).exitCode).toBe(0)
  })

  it('signs standard RS256 JWT with bounded claims and test key', () => {
    const jwt = createAppJwt('123', pem, now)
    const [header = '', claims = '', signature = ''] = jwt.split('.')
    expect(JSON.parse(Buffer.from(header, 'base64url').toString())).toEqual({ alg: 'RS256', typ: 'JWT' })
    expect(JSON.parse(Buffer.from(claims, 'base64url').toString())).toEqual({
      iat: now / 1000 - 60,
      exp: now / 1000 + 540,
      iss: '123',
    })
    expect(
      verify('RSA-SHA256', Buffer.from(`${header}.${claims}`), publicKey, Buffer.from(signature, 'base64url')),
    ).toBe(true)
  })

  it('checks installation owner/App, then requests exactly one repo and permissions', async () => {
    await mintReady()
    const dependencies = await mintDependencies()
    const result = await run(['mint', '--repo', 'JamesMillerBlog/blog'], context, dependencies)
    expect(result).toEqual({
      data: {
        token_expires_at: '2030-01-01T01:00:00Z',
        repo: 'JamesMillerBlog/blog',
        permissions: expectedPermissions,
      },
      errors: [],
      exitCode: 0,
    })
    const calls = dependencies.fetchImpl.mock.calls
    const first = required(calls[0])
    const second = required(calls[1])
    const secondHeaders = new Headers(second[1]?.headers)
    expect(first[0]).toBe('https://api.github.com/app/installations/456')
    expect(second[0]).toBe('https://api.github.com/app/installations/456/access_tokens')
    expect(parseJson(bodyText(second[1]))).toEqual({ repositories: ['blog'], permissions: expectedPermissions })
    expect(secondHeaders.get('Authorization')).toMatch(/^Bearer /)
    expect(secondHeaders.get('X-GitHub-Api-Version')).toBe('2022-11-28')
    expect(second[1]?.redirect).toBe('error')
    expect(dependencies.processRunner).toHaveBeenCalledWith('/usr/bin/security', [
      'find-generic-password',
      '-s',
      'sdlc-worker-app-key',
      '-a',
      'JamesMillerBlog',
      '-w',
    ])
    expect(JSON.stringify(result)).not.toContain(fakeToken)
    expect(JSON.stringify(result)).not.toContain(pem)
    expect(stdout.write).not.toHaveBeenCalled()
  })

  it('raw is explicit, never combined with JSON, and returns no printable data', async () => {
    await mintReady()
    const result = await run(
      ['mint', '--repo', 'JamesMillerBlog/blog', '--raw'],
      { ...context, json: false },
      await mintDependencies(),
    )
    expect(stdout.write).toHaveBeenCalledExactlyOnceWith(`${fakeToken}\n`)
    expect(result).toEqual({ data: null, errors: [], exitCode: 0 })
  })

  it('exposes token only through host helper for tmpfs delivery', async () => {
    await mintReady()
    const result = await mintInstallationToken('JamesMillerBlog/blog', { ...(await mintDependencies()), env })
    expect(result.token === fakeToken).toBe(true)
    expect(stdout.write).not.toHaveBeenCalled()
  })

  it('rejects wrong installation owner before minting', async () => {
    await mintReady()
    const dependencies = await mintDependencies()
    dependencies.fetchImpl.mockImplementationOnce(() =>
      Promise.resolve(Response.json({ app_id: 123, account: { login: 'other' } })),
    )
    const result = await run(['mint', '--repo', 'JamesMillerBlog/blog'], context, dependencies)
    expect(result.exitCode).toBe(1)
    expect(dependencies.fetchImpl).toHaveBeenCalledTimes(1)
  })

  it.each([
    { permissions: { ...expectedPermissions, workflows: 'write' } },
    { permissions: { contents: 'write' } },
    { expires_at: 'invalid' },
    { expires_at: '2020-01-01T00:00:00Z' },
    { repositories: [] },
    { repositories: [{ full_name: 'Other/blog' }] },
    { repositories: [{ full_name: 'JamesMillerBlog/blog' }, { full_name: 'JamesMillerBlog/agent-tools' }] },
    { token: '' },
  ])('fails closed on invalid or overbroad mint response %j', async change => {
    await mintReady()
    expect(
      (await run(['mint', '--repo', 'JamesMillerBlog/blog'], context, await mintDependencies(change))).exitCode,
    ).toBe(1)
  })

  it.each([403, 404, 422, 500])('never echoes GitHub error bodies (HTTP %i)', async status => {
    await mintReady()
    const dependencies = await mintDependencies()
    dependencies.fetchImpl.mockImplementation(() => Promise.resolve(new Response(`${pem} ${fakeToken}`, { status })))
    const result = await run(['mint', '--repo', 'JamesMillerBlog/blog'], context, dependencies)
    expect(result.errors).toEqual([`GitHub request failed (HTTP ${String(status)})`])
  })

  it('redacts malformed key, JSON, network and Keychain failures', async () => {
    await mintReady()
    let dependencies = await mintDependencies()
    dependencies.processRunner.mockResolvedValue('invalid-private-key')
    expect((await run(['mint', '--repo', 'JamesMillerBlog/blog'], context, dependencies)).errors).toEqual([
      'Worker App private key must be a valid RSA PEM',
    ])
    dependencies = await mintDependencies()
    dependencies.fetchImpl.mockImplementation(() => Promise.resolve(new Response('{')))
    expect((await run(['mint', '--repo', 'JamesMillerBlog/blog'], context, dependencies)).errors).toEqual([
      'GitHub returned invalid JSON',
    ])
    dependencies.fetchImpl.mockRejectedValue(new Error(fakeToken))
    expect(JSON.stringify(await run(['mint', '--repo', 'JamesMillerBlog/blog'], context, dependencies))).not.toContain(
      fakeToken,
    )
    dependencies.processRunner.mockRejectedValue(new Error(pem))
    expect((await run(['mint', '--repo', 'JamesMillerBlog/blog'], context, dependencies)).errors).toEqual([
      'Cannot read worker App key from macOS Keychain',
    ])
  })

  it('fails clearly off macOS without invoking subprocesses', async () => {
    await mintReady()
    const dependencies = { ...(await mintDependencies()), platform: 'linux' }
    expect((await run(['mint', '--repo', 'JamesMillerBlog/blog'], context, dependencies)).errors).toEqual([
      'Worker token minting requires macOS Keychain',
    ])
    expect(dependencies.processRunner).not.toHaveBeenCalled()
  })

  it('keeps PEM and hex off process argv and passes Keychain command through stdin', async () => {
    const processRunner = vi.fn<(command: string, args: string[], input?: string) => Promise<string>>(() =>
      Promise.resolve(''),
    )
    await storeKey(pem, processRunner)
    const [command, args, input] = required(processRunner.mock.calls[0])
    expect(command).toBe('/usr/bin/security')
    expect(args).toEqual(['-i'])
    expect(input).toBe(
      `add-generic-password -U -s sdlc-worker-app-key -a JamesMillerBlog -X ${Buffer.from(pem).toString('hex')}\n`,
    )
  })

  it('subprocess wrapper uses pipe stdin and sanitizes errors', async () => {
    const child = Object.assign(new EventEmitter(), {
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      stdin: new PassThrough(),
      kill: vi.fn(),
    })
    // reason: the double only implements the spawn call shape runProcess uses.
    const spawnImpl = vi.fn(() => child) as unknown as typeof spawn
    const result = runProcess('/usr/bin/security', ['-i'], 'not-a-real-secret\n', spawnImpl)
    child.stderr.write('SecKeychainItem: failed with sensitive details')
    child.emit('close', 0)
    await expect(result).rejects.toThrow('Keychain or browser command failed; check local access')
    expect(spawnImpl).toHaveBeenCalledWith('/usr/bin/security', ['-i'], { stdio: ['pipe', 'pipe', 'pipe'] })
  })

  it('opens auto-post form, rejects wrong state/path/method, exchanges once and stores key only in Keychain', async () => {
    await configure()
    let htmlPath = ''
    const fetched = vi.fn<(url: string | URL | Request, options?: RequestInit) => Promise<Response>>(async () =>
      Response.json({ ...(await fixture('manifest')), pem, client_secret: 'unused-sensitive-data' }),
    )
    const processRunner = vi.fn(async (command: string, args: string[]) => {
      if (command === '/usr/bin/open') {
        htmlPath = required(args[0])
        const html = await readFile(htmlPath, 'utf8')
        expect((await stat(htmlPath)).mode & 0o777).toBe(0o600)
        expect(html).toContain('document.forms[0].submit()')
        const { callback, manifest, action } = browserContext(html)
        expect(action).toMatch(/^https:\/\/github.com\/settings\/apps\/new\?state=/)
        expect(callback.hostname).toBe('127.0.0.1')
        expect(dig(manifest, 'default_permissions')).toEqual(expectedPermissions)
        expect((await fetch(new URL('/wrong', callback))).status).toBe(404)
        expect((await fetch(callback, { method: 'POST' })).status).toBe(404)
        const wrong = new URL(callback)
        wrong.searchParams.set('state', 'wrong')
        expect((await fetch(wrong)).status).toBe(400)
        const response = await fetch(callback)
        expect(response.status).toBe(200)
        expect(await response.text()).not.toContain(pem)
      }
      return ''
    })
    const result = await openAppManifest({ env, platform: 'darwin', fetchImpl: fetched, processRunner })
    expect(result).toEqual({ app_id: '123', keychain_service: 'sdlc-worker-app-key' })
    expect(fetched).toHaveBeenCalledTimes(1)
    expect(required(fetched.mock.calls[0])[0]).toBe('https://api.github.com/app-manifests/test-code/conversions')
    expect(new Headers(required(fetched.mock.calls[0])[1]?.headers).get('Authorization')).toBeNull()
    expect(required(processRunner.mock.calls[1])[0]).toBe('/usr/bin/security')
    expect(required(processRunner.mock.calls[1])[1]).toEqual(['-i'])
    expect(JSON.parse(await readFile(configFile(), 'utf8'))).toEqual({ app_id: '123', installation_id: null })
    expect(await readFile(configFile(), 'utf8')).not.toContain('PRIVATE KEY')
    await expect(access(htmlPath)).rejects.toThrow()
  })

  it('times out and removes form; callback listener no longer accepts connections', async () => {
    let htmlPath = ''
    let callback = new URL('http://127.0.0.1')
    const processRunner = vi.fn(async (_command: string, args: string[]) => {
      htmlPath = required(args[0])
      callback = browserContext(await readFile(htmlPath, 'utf8')).callback
      return ''
    })
    await expect(openAppManifest({ env, platform: 'darwin', processRunner, timeoutMs: 50 })).rejects.toThrow(
      'timed out',
    )
    await expect(access(htmlPath)).rejects.toThrow()
    await expect(fetch(callback)).rejects.toThrow()
  })

  it('rejects duplicate callbacks while exchanging only once', async () => {
    let release = () => {}
    let markStarted = () => {}
    const started = new Promise(resolve => {
      markStarted = () => {
        resolve(undefined)
      }
    })
    const held = new Promise(resolve => {
      release = () => {
        resolve(undefined)
      }
    })
    const fetchImpl = vi.fn(async () => {
      markStarted()
      await held
      return Response.json({ ...(await fixture('manifest')), pem })
    })
    const processRunner = vi.fn(async (command: string, args: string[]) => {
      if (command === '/usr/bin/open') {
        const { callback } = browserContext(await readFile(required(args[0]), 'utf8'))
        const first = fetch(callback)
        await started
        expect((await fetch(callback)).status).toBe(409)
        release()
        expect((await first).status).toBe(200)
      }
      return ''
    })
    await openAppManifest({ env, platform: 'darwin', processRunner, fetchImpl })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('cleans form and listener if browser launch fails', async () => {
    let htmlPath = ''
    let callback = new URL('http://127.0.0.1')
    const processRunner = vi.fn(async (_command: string, args: string[]) => {
      htmlPath = required(args[0])
      callback = browserContext(await readFile(htmlPath, 'utf8')).callback
      throw new Error('sensitive launch failure')
    })
    const result = await run(['app-manifest', '--open'], context, { platform: 'darwin', processRunner })
    expect(result).toEqual({
      data: null,
      errors: ['Token operation failed; check local configuration and credentials'],
      exitCode: 1,
    })
    await expect(access(htmlPath)).rejects.toThrow()
    await expect(fetch(callback)).rejects.toThrow()
  })

  it('does not overwrite malformed existing config', async () => {
    await mkdir(join(env.XDG_CONFIG_HOME, 'sdlc'), { recursive: true })
    await writeFile(configFile(), '{not-json')
    expect((await configure()).exitCode).toBe(1)
    expect(await readFile(configFile(), 'utf8')).toBe('{not-json')
  })

  it('Keychain failure keeps old config and does not disclose conversion secrets', async () => {
    await configure()
    const processRunner = vi.fn(async (command: string, args: string[]) => {
      if (command === '/usr/bin/open') {
        const { callback } = browserContext(await readFile(required(args[0]), 'utf8'))
        expect((await fetch(callback)).status).toBe(500)
        return ''
      }
      throw new Error(pem)
    })
    const result = await run(['app-manifest', '--open'], context, {
      platform: 'darwin',
      processRunner,
      fetchImpl: async () => Response.json({ ...(await fixture('manifest')), pem }),
    })
    expect(result.exitCode).toBe(1)
    expect(JSON.stringify(result)).not.toContain('PRIVATE KEY')
    expect(dig(parseJson(await readFile(configFile(), 'utf8')), 'installation_id')).toBe('456')
  })
})
