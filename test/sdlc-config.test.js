// @ts-check
import { describe, it, expect, afterEach } from 'vitest'
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import {
  DEFAULT_SDLC_CONFIG,
  SdlcConfigError,
  configPath,
  loadSdlcConfig,
  validateSdlcConfig,
  resolveHostPlacement,
} from '../src/lib/sdlc-config.js'
import { runCli } from '../src/cli.js'
import { WORKSPACE_RECIPE_ID, planWorkerStart } from '../bin/lib/start-agent.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const directories = []

afterEach(async () => {
  for (const dir of directories.splice(0)) {
    await rm(dir, { recursive: true, force: true })
  }
})

async function makeTempDir() {
  const dir = await mkdtemp(join(tmpdir(), 'sdlc-config-test-'))
  directories.push(dir)
  return dir
}

describe('SDLC config path resolution', () => {
  it('prefers SDLC_CONFIG over XDG_CONFIG_HOME and HOME', () => {
    expect(
      configPath({
        SDLC_CONFIG: '/custom/path/config.json',
        XDG_CONFIG_HOME: '/xdg',
        HOME: '/home/user',
      }),
    ).toBe('/custom/path/config.json')
  })

  it('uses XDG_CONFIG_HOME/sdlc/config.json when SDLC_CONFIG is unset', () => {
    expect(
      configPath({ XDG_CONFIG_HOME: '/xdg', HOME: '/home/user' }),
    ).toBe('/xdg/sdlc/config.json')
  })

  it('falls back to HOME/.config/sdlc/config.json', () => {
    expect(configPath({ HOME: '/home/user' })).toBe(
      '/home/user/.config/sdlc/config.json',
    )
  })
})

describe('SDLC config defaults', () => {
  it('defines safe defaults matching the repository schema', () => {
    expect(DEFAULT_SDLC_CONFIG).toEqual({
      version: 1,
      host: {
        workers: {
          agent: 'antigravity',
          model: 'gemini-helium',
          effort: 'medium',
        },
        fallback: [
          { agent: 'pi', model: 'openai-codex/gpt-6.1-sol', effort: 'medium' },
          { agent: 'claude', model: 'claude-sonnet-5-5', effort: 'medium' },
        ],
        unavailable: [],
      },
      container: {
        workers: {
          agent: 'pi',
          model: 'opencode/glm-5.3',
          effort: 'medium',
        },
      },
    })
  })
})

describe('SDLC config loading fallbacks', () => {
  it('returns defaults plus a clear warning when config file is missing', async () => {
    const dir = await makeTempDir()
    const path = join(dir, 'missing.json')
    const loaded = await loadSdlcConfig({ env: { SDLC_CONFIG: path } })
    expect(loaded.config).toEqual(DEFAULT_SDLC_CONFIG)
    expect(loaded.exists).toBe(false)
    expect(loaded.state).toBe('missing')
    expect(loaded.path).toBe(path)
    expect(loaded.warnings.length).toBeGreaterThan(0)
    expect(loaded.warnings[0]).toMatch(/missing|defaults/i)
    expect(loaded.sources['host.workers.agent']).toBe('default')
    expect(loaded.sources['host.workers.model']).toBe('default')
    expect(loaded.sources['host.fallback']).toBe('default')
    expect(loaded.sources['host.unavailable']).toBe('default')
    expect(loaded.sources['container.workers.model']).toBe('default')
  })

  it('returns defaults plus a warning when config file is unreadable', async () => {
    const dir = await makeTempDir()
    const path = join(dir, 'as-dir.json')
    await mkdir(path)
    const loaded = await loadSdlcConfig({ env: { SDLC_CONFIG: path } })
    expect(loaded.config).toEqual(DEFAULT_SDLC_CONFIG)
    expect(loaded.state).toBe('unreadable')
    expect(loaded.warnings.length).toBeGreaterThan(0)
    expect(loaded.warnings[0]).toMatch(/unreadable|defaults/i)
  })

  it.each(['{bad json', '[]', 'null', '"hello"', '42'])(
    'returns defaults plus a warning for invalid JSON %s',
    async (raw) => {
      const dir = await makeTempDir()
      const path = join(dir, 'bad.json')
      await writeFile(path, raw)
      const loaded = await loadSdlcConfig({ env: { SDLC_CONFIG: path } })
      expect(loaded.config).toEqual(DEFAULT_SDLC_CONFIG)
      expect(loaded.state).toBe('invalid_json')
      expect(loaded.warnings.length).toBeGreaterThan(0)
      expect(loaded.warnings[0]).toMatch(/invalid JSON|object|defaults/i)
    },
  )

  it('loads valid full config and marks every field source as file', async () => {
    const dir = await makeTempDir()
    const path = join(dir, 'config.json')
    const data = {
      version: 1,
      host: {
        workers: {
          agent: 'pi',
          model: 'openai-codex/gpt-6.1-sol',
          effort: 'low',
        },
        fallback: [
          { agent: 'antigravity', model: 'gemini-helium', effort: 'medium' },
          { agent: 'claude', model: 'claude-sonnet-5-5', effort: 'medium' },
        ],
        unavailable: ['antigravity'],
      },
      container: {
        workers: {
          agent: 'pi',
          model: 'opencode/glm-5.3',
          effort: 'medium',
        },
      },
    }
    await writeFile(path, JSON.stringify(data))
    const loaded = await loadSdlcConfig({ env: { SDLC_CONFIG: path } })
    expect(loaded.state).toBe('file')
    expect(loaded.exists).toBe(true)
    expect(loaded.warnings).toEqual([])
    expect(loaded.config).toEqual(data)
    expect(loaded.sources.version).toBe('file')
    expect(loaded.sources['host.workers.agent']).toBe('file')
    expect(loaded.sources['host.workers.model']).toBe('file')
    expect(loaded.sources['host.workers.effort']).toBe('file')
    expect(loaded.sources['host.fallback']).toBe('file')
    expect(loaded.sources['host.unavailable']).toBe('file')
    expect(loaded.sources['container.workers.agent']).toBe('file')
    expect(loaded.sources['container.workers.model']).toBe('file')
    expect(loaded.sources['container.workers.effort']).toBe('file')
  })

  it('merges partial config with defaults and tracks per-field sources', async () => {
    const dir = await makeTempDir()
    const path = join(dir, 'config.json')
    await writeFile(
      path,
      JSON.stringify({
        version: 1,
        host: {
          unavailable: ['antigravity'],
        },
      }),
    )
    const loaded = await loadSdlcConfig({ env: { SDLC_CONFIG: path } })
    expect(loaded.config.host.workers).toEqual(DEFAULT_SDLC_CONFIG.host.workers)
    expect(loaded.config.host.fallback).toEqual(DEFAULT_SDLC_CONFIG.host.fallback)
    expect(loaded.config.host.unavailable).toEqual(['antigravity'])
    expect(loaded.config.container.workers).toEqual(
      DEFAULT_SDLC_CONFIG.container.workers,
    )
    expect(loaded.sources['host.unavailable']).toBe('file')
    expect(loaded.sources['host.workers.agent']).toBe('default')
    expect(loaded.sources['host.fallback']).toBe('default')
    expect(loaded.sources['container.workers.model']).toBe('default')
  })

  it('coexists with token.js keys in config.json without rejecting or returning them', async () => {
    const dir = await makeTempDir()
    const path = join(dir, 'config.json')
    await writeFile(
      path,
      JSON.stringify({
        app_id: '12345',
        installation_id: '67890',
        allowed_repos: ['JamesMillerBlog/agent-tools'],
        token: 'SECRET_SENTINEL',
        version: 1,
        host: {
          unavailable: ['antigravity'],
        },
      }),
    )
    const loaded = await loadSdlcConfig({ env: { SDLC_CONFIG: path } })
    expect(loaded.config.host.unavailable).toEqual(['antigravity'])
    expect(JSON.stringify(loaded)).not.toContain('SECRET_SENTINEL')
    expect(JSON.stringify(loaded)).not.toContain('12345')
  })
})

describe('SDLC config validation and hard rules', () => {
  it.each([
    ['wrong version', { version: 2 }, /version/],
    ['string version', { version: '1' }, /version/],
    [
      'glm on host primary (pi)',
      {
        version: 1,
        host: {
          workers: { agent: 'pi', model: 'opencode/glm-5.3', effort: 'medium' },
        },
      },
      /host\.workers\.model/,
    ],
    [
      'glm on host primary (antigravity)',
      {
        version: 1,
        host: {
          workers: { agent: 'antigravity', model: 'glm-5.3', effort: 'medium' },
        },
      },
      /host\.workers\.model/,
    ],
    [
      'opencode on host fallback',
      {
        version: 1,
        host: {
          fallback: [
            { agent: 'pi', model: 'opencode/big-pickle', effort: 'medium' },
          ],
        },
      },
      /host\.fallback\[0\]\.model/,
    ],
    [
      'opencode-go on host',
      {
        version: 1,
        host: {
          workers: {
            agent: 'pi',
            model: 'opencode-go/glm-5.3',
            effort: 'medium',
          },
        },
      },
      /opencode-go/,
    ],
    [
      'opencode-go on container',
      {
        version: 1,
        container: {
          workers: {
            agent: 'pi',
            model: 'opencode-go/glm-5.3',
            effort: 'medium',
          },
        },
      },
      /opencode-go/,
    ],
    [
      'disallowed host agent',
      {
        version: 1,
        host: {
          workers: { agent: 'cursor', model: 'gpt-5', effort: 'medium' },
        },
      },
      /host\.workers\.agent/,
    ],
    [
      'disallowed fallback agent',
      {
        version: 1,
        host: {
          fallback: [
            { agent: 'codex', model: 'openai-codex/gpt-6.1-sol', effort: 'medium' },
          ],
        },
      },
      /host\.fallback\[0\]\.agent/,
    ],
    [
      'disallowed unavailable agent',
      {
        version: 1,
        host: { unavailable: ['unknown-agent'] },
      },
      /host\.unavailable/,
    ],
    [
      'claude wrong model',
      {
        version: 1,
        host: {
          fallback: [
            { agent: 'claude', model: 'claude-opus-5-5', effort: 'medium' },
          ],
        },
      },
      /host\.fallback\[0\]\.model/,
    ],
    [
      'claude wrong effort',
      {
        version: 1,
        host: {
          fallback: [
            { agent: 'claude', model: 'claude-sonnet-5-5', effort: 'high' },
          ],
        },
      },
      /host\.fallback\[0\]\.effort/,
    ],
    [
      'antigravity wrong model format',
      {
        version: 1,
        host: {
          workers: {
            agent: 'antigravity',
            model: 'openai-codex/gpt-6.1-sol',
            effort: 'medium',
          },
        },
      },
      /host\.workers\.model/,
    ],
    [
      'pi wrong host model format',
      {
        version: 1,
        host: {
          workers: { agent: 'pi', model: 'gpt-6.1-sol', effort: 'medium' },
        },
      },
      /host\.workers\.model/,
    ],
    [
      'container non-pi agent',
      {
        version: 1,
        container: {
          workers: {
            agent: 'claude',
            model: 'claude-sonnet-5-5',
            effort: 'medium',
          },
        },
      },
      /container\.workers\.agent/,
    ],
    [
      'container non-opencode model',
      {
        version: 1,
        container: {
          workers: {
            agent: 'pi',
            model: 'openai-codex/gpt-6.1-sol',
            effort: 'medium',
          },
        },
      },
      /container\.workers\.model/,
    ],
    [
      'invalid effort value',
      {
        version: 1,
        host: {
          workers: {
            agent: 'antigravity',
            model: 'gemini-helium',
            effort: 'ultra',
          },
        },
      },
      /host\.workers\.effort/,
    ],
    [
      'per-purpose override under host',
      {
        version: 1,
        host: { purposes: { review: { agent: 'claude' } } },
      },
      /host\.purposes/,
    ],
    [
      'per-purpose override under host.workers',
      {
        version: 1,
        host: {
          workers: {
            agent: 'antigravity',
            model: 'gemini-helium',
            effort: 'medium',
            overrides: {},
          },
        },
      },
      /host\.workers\.overrides/,
    ],
    [
      'per-purpose override under container',
      {
        version: 1,
        container: { purposes: {} },
      },
      /container\.purposes/,
    ],
    [
      'glm hold flag in config',
      {
        version: 1,
        glmHold: false,
      },
      /glmHold/,
    ],
    [
      'glm_hold flag in config',
      {
        version: 1,
        container: { glm_hold: false },
      },
      /container\.glm_hold/,
    ],
    [
      'non-array host.fallback',
      {
        version: 1,
        host: { fallback: 'pi' },
      },
      /host\.fallback/,
    ],
    [
      'non-array host.unavailable',
      {
        version: 1,
        host: { unavailable: 'antigravity' },
      },
      /host\.unavailable/,
    ],
    [
      'dot-delimited high-effort variant on host.workers.model',
      {
        version: 1,
        host: {
          workers: {
            agent: 'antigravity',
            model: 'gemini-neon.high',
            effort: 'medium',
          },
        },
      },
      /host\.workers\.model/,
    ],
    [
      'colon-delimited high-effort variant on host.workers.model',
      {
        version: 1,
        host: {
          workers: {
            agent: 'antigravity',
            model: 'gemini-neon:high',
            effort: 'medium',
          },
        },
      },
      /host\.workers\.model/,
    ],
    [
      'invalid role harness string',
      {
        version: 1,
        roles: { planner: { harness: 'bogus' } },
      },
      /roles\.planner\.harness/,
    ],
    [
      'non-string role agent',
      {
        version: 1,
        roles: { planner: { agent: 17 } },
      },
      /roles\.planner\.agent/,
    ],
    [
      'opencode-go model in role',
      {
        version: 1,
        roles: {
          planner: {
            harness: 'pi',
            model: 'opencode-go/glm-5.3',
            effort: 'medium',
          },
        },
      },
      /opencode-go/,
    ],
    [
      'low effort for claude role (harness)',
      {
        version: 1,
        roles: {
          planner: {
            harness: 'claude',
            model: 'claude-sonnet-5-5',
            effort: 'low',
          },
        },
      },
      /roles\.planner\.effort/,
    ],
    [
      'low effort for claude role (agent)',
      {
        version: 1,
        roles: {
          planner: {
            agent: 'claude',
            model: 'claude-sonnet-5-5',
            effort: 'low',
          },
        },
      },
      /roles\.planner\.effort/,
    ],
  ])('refuses %s and names the field', (_, raw, pattern) => {
    expect(() => validateSdlcConfig(raw)).toThrow(SdlcConfigError)
    expect(() => validateSdlcConfig(raw)).toThrow(pattern)
  })
})

describe('resolveHostPlacement', () => {
  it('picks primary when available', () => {
    expect(resolveHostPlacement(DEFAULT_SDLC_CONFIG)).toEqual({
      agent: 'antigravity',
      model: 'gemini-helium',
      effort: 'medium',
      source: 'primary',
    })
  })

  it('walks fallback order when primary is unavailable', () => {
    const withAgDown = {
      ...DEFAULT_SDLC_CONFIG,
      host: { ...DEFAULT_SDLC_CONFIG.host, unavailable: ['antigravity'] },
    }
    expect(resolveHostPlacement(withAgDown)).toEqual({
      agent: 'pi',
      model: 'openai-codex/gpt-6.1-sol',
      effort: 'medium',
      source: 'fallback[0]',
    })

    const withAgAndPiDown = {
      ...DEFAULT_SDLC_CONFIG,
      host: {
        ...DEFAULT_SDLC_CONFIG.host,
        unavailable: ['antigravity', 'pi'],
      },
    }
    expect(resolveHostPlacement(withAgAndPiDown)).toEqual({
      agent: 'claude',
      model: 'claude-sonnet-5-5',
      effort: 'medium',
      source: 'fallback[1]',
    })
  })

  it('throws when all host candidates are unavailable', () => {
    const allDown = {
      ...DEFAULT_SDLC_CONFIG,
      host: {
        ...DEFAULT_SDLC_CONFIG.host,
        unavailable: ['antigravity', 'pi', 'claude'],
      },
    }
    expect(() => resolveHostPlacement(allDown)).toThrow(/host\.unavailable/)
  })
})

describe('sdlc config CLI command', () => {
  async function invoke(args, env = {}) {
    let stdout = ''
    let stderr = ''
    const exitCode = await runCli(args, {
      cwd: root,
      env,
      stdout: (t) => {
        stdout += t
      },
      stderr: (t) => {
        stderr += t
      },
    })
    return { exitCode, stdout, stderr }
  }

  it('prints path honoring SDLC_CONFIG', async () => {
    const res = await invoke(['config', 'path', '--json'], {
      SDLC_CONFIG: '/tmp/custom-sdlc.json',
    })
    expect(res.exitCode).toBe(0)
    expect(JSON.parse(res.stdout).data).toEqual({
      path: '/tmp/custom-sdlc.json',
    })
  })

  it('show prints effective config and field sources without leaking other keys', async () => {
    const dir = await makeTempDir()
    const path = join(dir, 'config.json')
    await writeFile(
      path,
      JSON.stringify({
        version: 1,
        token: 'SECRET_SENTINEL',
        allowed_repos: ['JamesMillerBlog/secret-repo'],
        host: { unavailable: ['antigravity'] },
      }),
    )
    const res = await invoke(['config', 'show', '--json'], { SDLC_CONFIG: path })
    expect(res.exitCode).toBe(0)
    const data = JSON.parse(res.stdout).data
    expect(data.path).toBe(path)
    expect(data.config).toEqual({
      ...DEFAULT_SDLC_CONFIG,
      host: { ...DEFAULT_SDLC_CONFIG.host, unavailable: ['antigravity'] },
    })
    expect(data.sources['host.unavailable']).toBe('file')
    expect(data.sources['host.workers.agent']).toBe('default')
    expect(res.stdout).not.toContain('SECRET_SENTINEL')
    expect(res.stdout).not.toContain('secret-repo')
  })

  it('show exits 1 on invalid config value', async () => {
    const dir = await makeTempDir()
    const path = join(dir, 'config.json')
    await writeFile(
      path,
      JSON.stringify({
        version: 1,
        host: {
          workers: { agent: 'pi', model: 'opencode/glm-5.3', effort: 'medium' },
        },
      }),
    )
    const res = await invoke(['config', 'show', '--json'], { SDLC_CONFIG: path })
    expect(res.exitCode).toBe(1)
    expect(JSON.parse(res.stdout).errors.join(' ')).toMatch(/host\.workers\.model/)
  })

  it('validate exits 0 on valid file and missing file (with warning), 1 on invalid JSON or value', async () => {
    const dir = await makeTempDir()
    const missing = join(dir, 'missing.json')
    const rMissing = await invoke(['config', 'validate', '--json'], {
      SDLC_CONFIG: missing,
    })
    expect(rMissing.exitCode).toBe(0)
    expect(JSON.parse(rMissing.stdout).data.warnings.length).toBeGreaterThan(0)

    const valid = join(dir, 'valid.json')
    await writeFile(valid, JSON.stringify(DEFAULT_SDLC_CONFIG))
    const rValid = await invoke(['config', 'validate', '--json'], {
      SDLC_CONFIG: valid,
    })
    expect(rValid.exitCode).toBe(0)
    expect(JSON.parse(rValid.stdout).data.valid).toBe(true)

    const badJson = join(dir, 'bad-json.json')
    await writeFile(badJson, '{not-json')
    const rBadJson = await invoke(['config', 'validate', '--json'], {
      SDLC_CONFIG: badJson,
    })
    expect(rBadJson.exitCode).toBe(1)

    const badValue = join(dir, 'bad-value.json')
    await writeFile(
      badValue,
      JSON.stringify({
        version: 1,
        host: {
          workers: { agent: 'claude', model: 'claude-opus-5-5', effort: 'medium' },
        },
      }),
    )
    const rBadValue = await invoke(['config', 'validate', '--json'], {
      SDLC_CONFIG: badValue,
    })
    expect(rBadValue.exitCode).toBe(1)
    expect(JSON.parse(rBadValue.stdout).errors.join(' ')).toMatch(
      /host\.workers\.model/,
    )
  })

  it('rejects unknown subcommand or extra args with exit 2', async () => {
    expect((await invoke(['config'])).exitCode).toBe(2)
    expect((await invoke(['config', 'set'])).exitCode).toBe(2)
    expect((await invoke(['config', 'path', 'extra'])).exitCode).toBe(2)
  })

  it('works through real bin/sdlc executable with real exit codes', async () => {
    const dir = await makeTempDir()
    const path = join(dir, 'config.json')
    await writeFile(path, JSON.stringify(DEFAULT_SDLC_CONFIG))
    const ok = spawnSync(join(root, 'bin/sdlc'), ['config', 'validate'], {
      encoding: 'utf8',
      env: { ...process.env, SDLC_CONFIG: path },
    })
    expect(ok.status).toBe(0)

    await writeFile(
      path,
      JSON.stringify({ version: 1, host: { workers: { agent: 'pi', model: 'opencode-go/glm-5.3', effort: 'medium' } } }),
    )
    const bad = spawnSync(join(root, 'bin/sdlc'), ['config', 'validate'], {
      encoding: 'utf8',
      env: { ...process.env, SDLC_CONFIG: path },
    })
    expect(bad.status).toBe(1)
    expect(bad.stderr).toMatch(/opencode-go/)
  })
})

describe('start-agent Pi effort none-to-off mapping', () => {
  const proof = {
    schemaVersion: 1,
    computer: 'keith-computer',
    containerId: 'a'.repeat(64),
    environmentId: 'paired-environment',
    model: 'opencode/glm-5.3',
    effort: 'medium',
    recordedAt: '2026-12-20T00:00:00.000Z',
    evidence: { restartExit: 0, modelExit: 0, probesExit: 0, manifestExit: 0 },
  }
  const effortArg = (argv) => argv[argv.indexOf('--effort') + 1]

  it('maps effort none to off for Pi in workspace, host, and computer branches', () => {
    const piNoneConfig = {
      ...DEFAULT_SDLC_CONFIG,
      host: {
        ...DEFAULT_SDLC_CONFIG.host,
        workers: {
          agent: 'pi',
          model: 'openai-codex/gpt-6.1-sol',
          effort: 'none',
        },
      },
      container: {
        workers: {
          agent: 'pi',
          model: 'opencode/glm-5.3',
          effort: 'none',
        },
      },
    }

    const wsArgs = planWorkerStart(
      {
        target: 'workspace',
        repo: 'JamesMillerBlog/agent-tools',
        ticket: 'JAM-453',
        item: '66',
        spec: '/tmp/synthetic-task.md',
      },
      undefined,
      undefined,
      null,
      piNoneConfig,
      ['--recipe', WORKSPACE_RECIPE_ID],
    )
    expect(effortArg(wsArgs)).toBe('off')

    const hostArgs = planWorkerStart(
      {
        target: 'host',
        repo: 'agent-tools',
        item: '66',
        spec: '/tmp/synthetic-task.md',
      },
      undefined,
      undefined,
      null,
      piNoneConfig,
    )
    expect(effortArg(hostArgs)).toBe('off')

    const computerArgs = planWorkerStart(
      {
        target: 'keith-computer',
        repo: 'agent-tools',
        item: '66',
        spec: '/tmp/synthetic-task.md',
      },
      proof,
      'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
      null,
      piNoneConfig,
    )
    expect(effortArg(computerArgs)).toBe('off')
  })

  it('passes non-Pi none and other Pi effort values through unchanged', () => {
    const agNoneConfig = {
      ...DEFAULT_SDLC_CONFIG,
      host: {
        ...DEFAULT_SDLC_CONFIG.host,
        workers: {
          agent: 'antigravity',
          model: 'gemini-helium',
          effort: 'none',
        },
      },
      container: {
        workers: {
          agent: 'pi',
          model: 'opencode/glm-5.3',
          effort: 'low',
        },
      },
    }

    const hostArgs = planWorkerStart(
      {
        target: 'host',
        repo: 'agent-tools',
        item: '66',
        spec: '/tmp/synthetic-task.md',
      },
      undefined,
      undefined,
      null,
      agNoneConfig,
    )
    expect(effortArg(hostArgs)).toBe('none')

    const wsArgs = planWorkerStart(
      {
        target: 'workspace',
        repo: 'JamesMillerBlog/agent-tools',
        ticket: 'JAM-453',
        item: '66',
        spec: '/tmp/synthetic-task.md',
      },
      undefined,
      undefined,
      null,
      agNoneConfig,
      ['--recipe', WORKSPACE_RECIPE_ID],
    )
    expect(effortArg(wsArgs)).toBe('low')
  })
})
