import { describe, expect, it, vi } from 'vitest'
import { writeFile } from 'node:fs/promises'
import { publish } from '../src/commands/push-from-container.js'

const CONTAINER_ID = 'a'.repeat(64)
const BODY = [
  '--summary',
  'Pass branch ticket as SDLC_TICKET when creating the publish recipe container.',
  '--verification',
  'Ran vitest run test/push-from-container-contract.test.js, exit 0.',
  '--risks',
  'None: scoped to publish container ticket env and proof extension handling',
]

function makeFixture(contextOutput = '') {
  const calls = []
  const execute = vi.fn(async (command, argv, input, env) => {
    calls.push({ command, argv, input, env: env ? { ...env } : undefined })
    if (command === 'git' && argv[0] === 'bundle' && argv[1] === 'create') {
      await writeFile(argv[2], 'mock-bundle')
      return ''
    }
    if (command === 'git' && argv[0] === 'log') {
      return 'fix: proof transport\n\nTicket: JAM-353\n'
    }
    if (command === 'git' && argv[0] === 'remote') {
      return 'https://github.com/JamesMillerBlog/agent-tools.git\n'
    }
    if (argv.includes('recipe') && argv.includes('create')) {
      return JSON.stringify({
        userData: { containerId: CONTAINER_ID },
        connection: { projectRoot: '/work/agent-tools' },
      })
    }
    if (argv.includes('--input-type=module')) {
      return contextOutput
    }
    if (argv.includes('pr') && argv.includes('open')) {
      return JSON.stringify({
        ok: true,
        data: { url: 'https://github.com/JamesMillerBlog/agent-tools/pull/126' },
      })
    }
    return ''
  })
  return { execute, calls }
}

describe('push-from-container contract proof provisioning', () => {
  it('creates the recipe container with SDLC_TICKET set to the branch ticket', async () => {
    const callerEnv = {
      PATH: process.env.PATH,
      GH_TOKEN: 'should-be-stripped',
      GITHUB_TOKEN: 'should-also-be-stripped',
    }
    const { execute, calls } = makeFixture()

    await publish(['sdlc/JAM-353/proof-transport-json', ...BODY], { env: callerEnv, execute })

    const createCall = calls.find(({ argv }) => argv.includes('recipe') && argv.includes('create'))
    expect(createCall).toBeDefined()
    expect(createCall.env?.SDLC_TICKET).toBe('JAM-353')
    expect(createCall.env?.GH_TOKEN).toBeUndefined()
    expect(createCall.env?.GITHUB_TOKEN).toBeUndefined()
    const destroyCall = calls.find(({ argv }) => argv.includes('recipe') && argv.includes('destroy'))
    expect(destroyCall?.env?.SDLC_TICKET).toBeUndefined()
    expect(callerEnv.SDLC_TICKET).toBeUndefined()
  })

  it('refuses explicit --reqs outside the contract proof-context', async () => {
    const contractContext = JSON.stringify({
      v: 1,
      contract: {
        ticket: 'JAM-353',
        hash: 'e'.repeat(64),
        approvedAt: '2026-12-22T16:36:44Z',
      },
      requirements: {
        'REQ-PFC-1': 'Keep .json proof record extension',
        'REQ-PFC-2': 'Set SDLC_TICKET on recipe create',
      },
    })
    const { execute, calls } = makeFixture(contractContext)

    await expect(
      publish(['sdlc/JAM-353/proof-transport-json', '--reqs', 'REQ-OTHER-9', ...BODY], {
        env: { PATH: process.env.PATH },
        execute,
      }),
    ).rejects.toThrow('not declared in approved contract')

    expect(calls.some(({ argv }) => argv.includes('pr') && argv.includes('open'))).toBe(false)
    expect(calls.at(-1)?.argv).toContain('destroy')
  })

  it('resolves contract REQs from proof-context.json when --reqs is omitted', async () => {
    const contractContext = JSON.stringify({
      v: 1,
      contract: {
        ticket: 'JAM-353',
        hash: 'e'.repeat(64),
        approvedAt: '2026-12-22T16:36:44Z',
      },
      requirements: {
        'REQ-PFC-1': 'Keep .json proof record extension',
        'REQ-PFC-2': 'Set SDLC_TICKET on recipe create',
      },
    })
    const { execute, calls } = makeFixture(contractContext)

    await publish(['sdlc/JAM-353/proof-transport-json', ...BODY], {
      env: { PATH: process.env.PATH },
      execute,
    })

    const createCall = calls.find(({ argv }) => argv.includes('recipe') && argv.includes('create'))
    expect(createCall.env?.SDLC_TICKET).toBe('JAM-353')
    const openCall = calls.find(({ argv }) => argv.includes('pr') && argv.includes('open'))
    expect(openCall.argv[openCall.argv.indexOf('--reqs') + 1]).toBe('REQ-PFC-1,REQ-PFC-2')
  })
})
