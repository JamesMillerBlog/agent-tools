import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { commands, help, runCli } from '../src/cli.ts'
import type { CommandContext, CommandHandler } from '../src/cli.ts'
import { dig, failure, success } from '../src/lib/json.ts'
import { parseEnvelope, parseJson } from './helpers/json.ts'

const root = fileURLToPath(new URL('../', import.meta.url))
let home = ''
beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), 'sdlc-cli-'))
})
afterAll(async () => {
  await rm(home, { recursive: true, force: true })
})

/**
 * Contract harness: later command suites register cases here or call runCli with
 * their real run export as loadCommand. This tests the same router as bin/sdlc.
 */
async function invoke(args: string[], options: Parameters<typeof runCli>[1] = {}) {
  let stdout = ''
  let stderr = ''
  const exitCode = await runCli(args, {
    env: { HOME: home },
    cwd: root,
    ...options,
    stdout: text => {
      stdout += text
    },
    stderr: text => {
      stderr += text
    },
  })
  return { exitCode, stdout, stderr }
}

function assertContract(result: Awaited<ReturnType<typeof invoke>>, command: string) {
  expect(result.stdout.trim().split('\n')).toHaveLength(1)
  const json = parseEnvelope(result.stdout)
  expect(Object.keys(json)).toEqual(['ok', 'command', 'data', 'errors'])
  expect(json.command).toBe(command)
  expect(json.ok).toBe(result.exitCode === 0)
  expect(Array.isArray(json.errors)).toBe(true)
  expect(json.errors.every(error => typeof error === 'string')).toBe(true)
  expect(json.errors.length === 0).toBe(json.ok)
  expect(result.stderr).toBe('')
  return json
}

describe('REQ-SDLC-07 AC-1 help and routing', () => {
  it('matches the TS help golden file through executable entrypoint', async () => {
    const result = spawnSync(join(root, 'bin/sdlc'), ['--help'], { encoding: 'utf8' })
    expect(result.error).toBeUndefined()
    expect(result.status).toBe(0)
    expect(result.stderr).toBe('')
    expect(result.stdout).toBe(await readFile(join(root, 'test/golden/help-ts.txt'), 'utf8'))
    expect(result.stdout).toBe(help)
  })

  it('renders help/version without loading handlers', async () => {
    const loadCommand = vi.fn(() => {
      throw new Error('must not load')
    })
    for (const args of [['--help'], ['token', '--help'], ['--version'], ['--help', '--json']]) {
      expect((await invoke(args, { loadCommand })).exitCode).toBe(0)
    }
    expect(loadCommand).not.toHaveBeenCalled()
  })

  it('accepts either order of global version and JSON flags', async () => {
    for (const args of [
      ['--version', '--json'],
      ['--json', '--version'],
    ]) {
      const result = await invoke(args)
      expect(result.exitCode).toBe(0)
      expect(dig(assertContract(result, 'sdlc').data, 'version')).toBe(
        dig(parseJson(await readFile(join(root, 'package.json'), 'utf8')), 'version'),
      )
    }
  })

  it.each([
    [],
    ['unknown'],
    ['--wat'],
    ['--help', '--wat'],
    ['unknown', '--help'],
    ['--version', 'extra'],
    ['token', '--version'],
    ['--wat', '--version'],
    ['--version', '--', 'extra'],
    ['--', '--version'],
  ])('rejects usage %j', async (...args) => {
    const result = await invoke(['--json', ...args])
    expect(result.exitCode).toBe(2)
    assertContract(result, args[0] && !args[0].startsWith('-') ? args[0] : 'sdlc')
  })

  it('keeps human diagnostics on stderr', async () => {
    const result = await invoke(['grant'])
    expect(result.exitCode).toBe(2)
    expect(result.stdout).toBe('')
    expect(result.stderr).toBe('sdlc: not yet (S3)\n')
  })
})

describe('REQ-SDLC-07 AC-2 command contract registration', () => {
  // Every CLI command is registered, including unshipped commands. New commands
  // belong in src/cli.ts commands and get this contract check automatically.
  it.each(commands)('$name always returns a JSON envelope', async ({ name, slice }) => {
    // check runs the real handler; give it an empty directory so it reports 'not opted in'.
    const result = await invoke([name, '--json'], { cwd: name === 'check' ? home : root })
    const json = assertContract(result, name)
    if (slice !== 'S0' && slice !== 'TS') {
      expect(result.exitCode).toBe(2)
      expect(json.errors).toEqual([`not yet (${slice})`])
    }
  })

  // Later handlers can reuse this registration pattern with their run export.
  for (const definition of commands.filter(command => command.slice === 'S0')) {
    it.each([0, 1, 2, 3] as const)(`${definition.name} preserves handler exit %i`, async exitCode => {
      const result = await invoke([definition.name, '--json'], {
        loadCommand: () =>
          Promise.resolve({
            run: () => (exitCode === 0 ? success({ checked: true }) : failure('safe failure', exitCode)),
          }),
      })
      expect(result.exitCode).toBe(exitCode)
      assertContract(result, definition.name)
    })
  }

  it('removes global --json and passes explicit handler context', async () => {
    const run = vi.fn(() => success(null))
    const result = await invoke(['--json', 'pr', 'open', '--ticket', 'JAM-335'], {
      loadCommand: () => Promise.resolve({ run }),
    })
    assertContract(result, 'pr')
    expect(run).toHaveBeenCalledWith(
      ['open', '--ticket', 'JAM-335'],
      expect.objectContaining({ json: true, cwd: root, env: { HOME: home } }),
    )
  })

  it('honors -- as the end of global options', async () => {
    const run = vi.fn((...[args]: Parameters<CommandHandler>) => success(args))
    await invoke(['pr', '--json', '--', '--help', '--json'], { loadCommand: () => Promise.resolve({ run }) })
    expect(run.mock.calls[0]?.[0]).toEqual(['--help', '--json'])
  })

  it('retains safe partial data for failed human-mode checks', async () => {
    const result = await invoke(['status'], {
      loadCommand: () => Promise.resolve({ run: () => failure('config unreadable', 1, { version: '0.0.0' }) }),
    })
    expect(result.exitCode).toBe(1)
    expect(JSON.parse(result.stdout)).toEqual({ version: '0.0.0' })
    expect(result.stderr).toContain('config unreadable')
  })

  it('buffers human output for raw-token style handlers without extra JSON', async () => {
    const result = await invoke(['token', '--raw'], {
      loadCommand: () =>
        Promise.resolve({
          run: (_args: string[], context: CommandContext) => {
            context.stdout('RAW_SENTINEL\n')
            return success(null)
          },
        }),
    })
    expect(result).toEqual({ exitCode: 0, stdout: 'RAW_SENTINEL\n', stderr: '' })
  })

  it('blocks handler stdout in JSON mode before output can leak', async () => {
    const result = await invoke(['token', '--json'], {
      loadCommand: () =>
        Promise.resolve({
          run: (_args: string[], context: CommandContext) => {
            context.stdout('SECRET_SENTINEL')
            return success(null)
          },
        }),
    })
    expect(result.exitCode).toBe(1)
    assertContract(result, 'token')
    expect(result.stdout).not.toContain('SECRET_SENTINEL')
  })

  it('discards buffered output when handlers fail', async () => {
    const result = await invoke(['token'], {
      loadCommand: () =>
        Promise.resolve({
          run: (_args: string[], context: CommandContext) => {
            context.stdout('SECRET_SENTINEL')
            return failure('refused')
          },
        }),
    })
    expect(result.stdout).toBe('')
    expect(result.exitCode).toBe(1)
  })

  it('detects an unimplemented sibling handler without editing it', async () => {
    const result = await invoke(['token', '--json'], { loadCommand: () => Promise.resolve({}) })
    expect(result.exitCode).toBe(2)
    expect(assertContract(result, 'token').errors[0]).toContain('pending S0 handler')
  })

  it.each(['import', 'handler'])('sanitizes unexpected %s exceptions', async origin => {
    const loadCommand = () => {
      if (origin === 'import') return Promise.reject(new Error('SECRET_SENTINEL'))
      return Promise.resolve({
        run: () => {
          throw new Error('SECRET_SENTINEL')
        },
      })
    }
    const result = await invoke(['token', '--json'], { loadCommand })
    expect(result.exitCode).toBe(1)
    expect(assertContract(result, 'token').errors).toEqual(['command failed'])
    expect(result.stdout).not.toContain('SECRET_SENTINEL')
  })

  it.each([
    null,
    {},
    { data: null, errors: [], exitCode: 1 },
    { data: null, errors: ['bad'], exitCode: 0 },
    { data: null, errors: [new Error('secret')], exitCode: 2 },
    { data: undefined, errors: [], exitCode: 0 },
    { data: null, errors: [], exitCode: 9 },
    { data: 1n, errors: [], exitCode: 0 },
    { data: () => {}, errors: [], exitCode: 0 },
  ])('fails closed on malformed handler result %#', async value => {
    const result = await invoke(['ci', '--json'], {
      loadCommand: () => Promise.resolve({ run: (() => value) as CommandHandler }),
    })
    expect(result.exitCode).toBe(1)
    expect(assertContract(result, 'ci').errors).toEqual(['invalid command result'])
  })
})

describe('REQ-TOOLS-05 Mac CLI status', () => {
  it('reports installed version, absent config and the locked image', async () => {
    const result = await invoke(['status', '--json'])
    expect(result.exitCode).toBe(0)
    const data = assertContract(result, 'status').data
    expect(dig(data, 'version')).toBe(dig(parseJson(await readFile(join(root, 'package.json'), 'utf8')), 'version'))
    expect(dig(data, 'config')).toEqual({ path: join(home, '.config/sdlc/config.json'), state: 'missing' })
    const lock = await readFile(join(root, 'image.lock'), 'utf8')
    expect(dig(data, 'image_digest')).toBe(lock.match(/^digest:\s*(sha256:[a-f0-9]{64})\s*$/m)?.[1] ?? null)
  })

  it('rejects unknown status options', async () => {
    const result = await invoke(['status', '--wat', '--json'])
    expect(result.exitCode).toBe(2)
    assertContract(result, 'status')
  })

  it('distinguishes malformed and unreadable config without exposing contents', async () => {
    const configHome = join(home, 'bad')
    await mkdir(join(configHome, 'sdlc'), { recursive: true })
    const path = join(configHome, 'sdlc/config.json')
    for (const contents of ['SECRET_SENTINEL', '[]', 'null']) {
      await writeFile(path, contents)
      const result = await invoke(['status', '--json'], { env: { XDG_CONFIG_HOME: configHome } })
      expect(result.exitCode).toBe(1)
      expect(dig(assertContract(result, 'status').data, 'config', 'state')).toBe('malformed')
      expect(result.stdout).not.toContain('SECRET_SENTINEL')
    }
    await rm(path)
    await mkdir(path)
    const result = await invoke(['status', '--json'], { env: { XDG_CONFIG_HOME: configHome } })
    expect(result.exitCode).toBe(1)
    expect(dig(assertContract(result, 'status').data, 'config', 'state')).toBe('unreadable')
  })

  it('honors XDG_CONFIG_HOME and never returns config values', async () => {
    const configHome = join(home, 'configured')
    await mkdir(join(configHome, 'sdlc'), { recursive: true })
    await writeFile(join(configHome, 'sdlc/config.json'), JSON.stringify({ appId: 123, token: 'SECRET_SENTINEL' }))
    const result = await invoke(['status', '--json'], { env: { XDG_CONFIG_HOME: configHome } })
    expect(result.exitCode).toBe(0)
    expect(dig(assertContract(result, 'status').data, 'config', 'state')).toBe('configured')
    expect(result.stdout).not.toContain('SECRET_SENTINEL')
  })
})
