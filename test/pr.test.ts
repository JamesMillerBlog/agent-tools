import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import { run as runPr, renderBody } from '../src/commands/pr.ts'
import { createGitHub, readToken } from '../src/lib/github.ts'
import { runCli } from '../src/cli.ts'
import type { CommandContext } from '../src/cli.ts'
import { dig } from '../src/lib/json.ts'
import { parseJson } from './helpers/json.ts'
import { required } from './helpers/required.ts'

// Existing suites exercise PR flow only; privacy has its own suite (privacy.test.js)
// plus the pr integration cases at the end of this file.
const run = (args: string[], context: CommandContext, deps: Parameters<typeof runPr>[2] = {}) =>
  runPr(args, context, { privacy: async () => {}, ...deps })
const cwd = fileURLToPath(new URL('./fixtures/repo', import.meta.url))
const head = 'a'.repeat(40)
const other = 'b'.repeat(40)
const ctx = { cwd, env: { GH_TOKEN: 'stub-token' }, json: true, stdout: vi.fn(), stderr: vi.fn() }
const missingToken = () => Promise.reject(Object.assign(new Error('not found'), { code: 'ENOENT' }))
type Req = { path: string; search: URLSearchParams; method: string; body: unknown }
type Overrides = { request?: (request: Req) => Response | undefined }

const git = vi.fn((args: string[]) =>
  Promise.resolve().then(() => {
    if (args[0] === 'remote') return 'git@github.com:owner/repo.git'
    if (args[0] === 'symbolic-ref') return 'feature/demo'
    if (args[0] === 'log') return 'feat: example'
    if (args[0] === 'push') return ''
    throw new Error(`Unexpected git ${String(args)}`)
  }),
)
const reply = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status })

/** Request-boundary fake. Unknown requests throw; no real network fallback. */
type Opts = { method: string; body?: string; redirect: string; headers: Record<string, string> }
type FakeFetch = (url: string, options: Opts) => Promise<Response>
// reason: the double only accepts the string URL and plain-object options that src/lib/github.ts sends.
const asFetch = (fake: FakeFetch) => fake as unknown as typeof fetch

function network(handler: (request: Req) => Response) {
  return vi.fn((url: string, options: Opts) => {
    expect(url.startsWith('https://api.github.com/')).toBe(true)
    expect(options.headers['Authorization']).toBe('Bearer stub-token')
    expect(options.redirect).toBe('error')
    expect(options.headers['X-GitHub-Api-Version']).toBe('2022-11-28')
    const parsed = new URL(url)
    const body: unknown = options.body ? JSON.parse(options.body) : undefined
    return Promise.resolve(
      handler({ path: parsed.pathname, search: parsed.searchParams, method: options.method, body }),
    )
  })
}

type WaitState = { check_runs: { conclusion?: unknown }[]; resolved: boolean }

async function fixture(state: string): Promise<WaitState> {
  // reason: the fixture files carry exactly the check_runs and resolved fields waitNetwork reads.
  return JSON.parse(await readFile(new URL(`./fixtures/github/pr-${state}.json`, import.meta.url), 'utf8')) as WaitState
}

const openPr = (extra: Record<string, unknown> = {}) => ({
  state: 'open',
  head: { sha: head },
  mergeable: true,
  mergeable_state: 'clean',
  user: { login: 'author' },
  ...extra,
})
/** Review thread as GitHub returns it: opened by a reviewer, optionally replied to. */
const thread = (resolved: boolean, repliers = ['author'], id = 1) => ({
  isResolved: resolved,
  comments: {
    nodes: [
      { url: `https://github.com/owner/repo/pull/7#discussion_r${String(id)}`, author: { login: 'reviewer' } },
      ...repliers.map(login => ({
        url: `https://github.com/owner/repo/pull/7#discussion_r${String(id)}0`,
        author: { login },
      })),
    ],
  },
})

function waitNetwork(state: WaitState, overrides: Overrides = {}) {
  return network(request => {
    const { path, method, body, search } = request
    if (overrides.request) {
      const response = overrides.request(request)
      if (response) return response
    }
    if (method === 'GET' && path === '/repos/owner/repo/pulls/7') return reply(openPr())
    if (path.endsWith('/pulls/7/reviews')) return reply([])
    if (path.endsWith('/check-runs')) {
      expect(search.get('filter')).toBe('latest')
      expect(search.get('per_page')).toBe('100')
      return reply({ check_runs: state.check_runs })
    }
    if (path.endsWith('/statuses')) return reply([])
    if (path === '/graphql') {
      expect(dig(body, 'variables')).toMatchObject({ owner: 'owner', name: 'repo', number: 7 })
      expect(dig(body, 'query')).toContain('isResolved')
      return reply({
        data: {
          repository: {
            pullRequest: {
              reviewThreads: { nodes: [thread(state.resolved)], pageInfo: { hasNextPage: false, endCursor: null } },
            },
          },
        },
      })
    }
    throw new Error(`Unexpected ${method} ${path}`)
  })
}

function invoke(args: string[], fetchImpl: FakeFetch, extra: Parameters<typeof run>[2] = {}) {
  return run(args, ctx, { fetchImpl: asFetch(fetchImpl), git, readTokenFile: missingToken, ...extra })
}

const openArgs = ['open', '--ticket', 'JAM-335', '--reqs', 'REQ-TOOLS-02', 'REQ-SDLC-07']
function openNetwork(overrides: Overrides = {}) {
  return network(request => {
    const { path, method, body } = request
    if (overrides.request) {
      const response = overrides.request(request)
      if (response) return response
    }
    if (path === '/repos/owner/repo' && method === 'GET') return reply({ default_branch: 'main' })
    if (path === '/repos/owner/repo/pulls' && method === 'GET') return reply([])
    if (path === '/repos/owner/repo/pulls' && method === 'POST')
      return reply({ number: 7, body: dig(body, 'body') }, 201)
    if (path === '/repos/owner/repo/pulls/7' && method === 'PATCH') return reply({ number: 7 })
    if (path.endsWith('/git/ref/heads/sdlc-proofs')) return reply({ message: 'Not Found' }, 404)
    if (path.endsWith('/git/blobs') || path.endsWith('/git/trees') || path.endsWith('/git/commits'))
      return reply({ sha: other }, 201)
    if (path.endsWith('/git/refs') && method === 'POST') return reply({ ref: dig(body, 'ref') }, 201)
    throw new Error(`Unexpected ${method} ${path}`)
  })
}

describe('REQ-TOOLS-02 AC-1 PR open and proofs', () => {
  it('preserves every template heading, pushes feature branch, opens REST PR and uploads binary proof to an orphan branch', async () => {
    const api = openNetwork()
    const result = await invoke([...openArgs, '--proof', '.github/pull_request_template.md', '--base', 's0/token'], api)
    expect(result.exitCode).toBe(0)
    const requests = api.mock.calls.map(([url, options]) => ({
      url,
      method: options.method,
      body: options.body ? parseJson(options.body) : undefined,
    }))
    const created = required(requests.find(req => req.url.endsWith('/pulls') && req.method === 'POST'))
    expect(created.body).toMatchObject({ title: 'feat: example', head: 'feature/demo', base: 's0/token' })
    const filled = dig(required(requests.find(req => req.method === 'PATCH')).body, 'body')
    const template = await readFile(`${cwd}/.github/pull_request_template.md`, 'utf8')
    for (const heading of required(template.match(/^#+ .+$/gm))) expect(filled).toContain(heading)
    expect(filled).toContain('<!-- sdlc:pr v1 -->')
    expect(filled).toContain('https://linear.app/issue/JAM-335')
    expect(filled).toContain('REQ-TOOLS-02, REQ-SDLC-07')
    expect(filled).toContain(`https://github.com/owner/repo/blob/${other}/7/pull_request_template.md`)
    expect(git).toHaveBeenCalledWith(['push', '--', 'origin', 'HEAD:refs/heads/feature/demo'], ctx)
    expect(dig(required(requests.find(req => req.url.endsWith('/git/commits'))).body, 'parents')).toEqual([])
    expect(dig(required(requests.find(req => req.url.endsWith('/git/refs'))).body, 'ref')).toBe(
      'refs/heads/sdlc-proofs',
    )
    expect(dig(required(requests.find(req => req.url.endsWith('/git/trees'))).body, 'tree', '0', 'path')).toBe(
      '7/pull_request_template.md',
    )
    const blob = required(requests.find(req => req.url.endsWith('/git/blobs'))).body
    expect(dig(blob, 'encoding')).toBe('base64')
    expect(Buffer.from(String(dig(blob, 'content')), 'base64').toString()).toBe(template)
  })

  it('updates proof branch without force and preserves other proof files through base_tree', async () => {
    const api = openNetwork({
      request: ({ path, method }) => {
        if (path.endsWith('/git/ref/heads/sdlc-proofs')) return reply({ object: { sha: head } })
        if (path.endsWith(`/git/commits/${head}`)) return reply({ tree: { sha: head } })
        if (path.endsWith('/git/refs/heads/sdlc-proofs') && method === 'PATCH') return reply({})
        return undefined
      },
    })
    expect((await invoke([...openArgs, '--proof', '.github/pull_request_template.md'], api)).exitCode).toBe(0)
    const payload = (suffix: string) =>
      parseJson(
        required(
          required(api.mock.calls.find(([url, options]) => url.endsWith(suffix) && options.method === 'POST'))[1].body,
        ),
      )
    expect(dig(payload('/git/trees'), 'base_tree')).toBe(head)
    expect(dig(payload('/git/commits'), 'parents')).toEqual([head])
    const update = required(api.mock.calls.find(([url]) => url.endsWith('/git/refs/heads/sdlc-proofs')))
    expect(JSON.parse(required(update[1].body))).toEqual({ sha: other, force: false })
  })

  it.each([409, 422])('fails safely when orphan ref creation races (HTTP %i)', async status => {
    const api = openNetwork({
      request: ({ path, method }) => (path.endsWith('/git/refs') && method === 'POST' ? reply({}, status) : undefined),
    })
    const result = await invoke([...openArgs, '--proof', '.github/pull_request_template.md'], api)
    expect(result.exitCode).toBe(1)
    expect(result.data).toMatchObject({ number: 7 })
    expect(api.mock.calls.some(([, options]) => options.method === 'PATCH')).toBe(false)
  })

  it('does not treat missing existing proof commit as absent proof branch', async () => {
    const api = openNetwork({
      request: ({ path }) => {
        if (path.endsWith('/git/ref/heads/sdlc-proofs')) return reply({ object: { sha: head } })
        if (path.endsWith(`/git/commits/${head}`)) return reply({}, 404)
        return undefined
      },
    })
    expect((await invoke([...openArgs, '--proof', '.github/pull_request_template.md'], api)).exitCode).toBe(1)
    expect(api.mock.calls.some(([url, options]) => url.endsWith('/git/refs') && options.method === 'POST')).toBe(false)
  })

  it('reuses existing PR and keeps author prose instead of recreating it', async () => {
    const api = openNetwork({
      request: ({ path, method }) =>
        path.endsWith('/pulls') && method === 'GET'
          ? reply([{ number: 7, body: 'Human summary\n\n<!-- sdlc:pr v1 -->old<!-- /sdlc:pr -->\nHuman footer' }])
          : undefined,
    })
    expect((await invoke(openArgs, api)).exitCode).toBe(0)
    expect(api.mock.calls.some(([url, options]) => url.endsWith('/pulls') && options.method === 'POST')).toBe(false)
    const body = String(
      dig(
        parseJson(required(required(api.mock.calls.find(([, options]) => options.method === 'PATCH'))[1].body)),
        'body',
      ),
    )
    expect(body.startsWith('Human summary')).toBe(true)
    expect(body.endsWith('Human footer')).toBe(true)
    expect(body).not.toContain('old')
  })

  it('recovers a duplicate-create race using matching head/base lookup', async () => {
    let lookups = 0
    const api = openNetwork({
      request: ({ path, method }) => {
        if (path.endsWith('/pulls') && method === 'GET')
          return reply(++lookups === 1 ? [] : [{ number: 7, body: 'Concurrent PR' }])
        if (path.endsWith('/pulls') && method === 'POST') return reply({}, 422)
        return undefined
      },
    })
    expect((await invoke(openArgs, api)).exitCode).toBe(0)
    expect(lookups).toBe(2)
  })

  it('fails closed on proof upload error, reports opened PR and never echoes upstream body', async () => {
    const api = openNetwork({
      request: ({ path }) => (path.endsWith('/git/blobs') ? reply({ message: 'SENSITIVE_SENTINEL' }, 403) : undefined),
    })
    const result = await invoke([...openArgs, '--proof', '.github/pull_request_template.md'], api)
    expect(result.exitCode).toBe(1)
    expect(result.data).toMatchObject({ number: 7 })
    expect(JSON.stringify(result)).not.toContain('SENSITIVE_SENTINEL')
    expect(api.mock.calls.some(([, options]) => options.method === 'PATCH')).toBe(false)
  })

  it.each(['main', 'master', 'sdlc-proofs', ''])('refuses unsafe/detached branch %j before any push', async branch => {
    const runGit = vi.fn((args: string[]) => (args[0] === 'symbolic-ref' ? Promise.resolve(branch) : git(args)))
    expect((await invoke(openArgs, openNetwork(), { git: runGit })).exitCode).toBe(2)
    expect(runGit.mock.calls.some(([args]) => args[0] === 'push')).toBe(false)
  })

  it('rejects duplicate proof names before pushing', async () => {
    const runGit = vi.fn(git)
    expect(
      (
        await invoke(
          [...openArgs, '--proof', '.github/pull_request_template.md', '.github/pull_request_template.md'],
          openNetwork(),
          { git: runGit },
        )
      ).exitCode,
    ).toBe(2)
    expect(runGit.mock.calls.some(([args]) => args[0] === 'push')).toBe(false)
  })

  it('supports --wait after opening', async () => {
    const open = openNetwork()
    const wait = waitNetwork(await fixture('green-resolved'))
    const api = async (url: string, options: Opts) =>
      (/\/pulls\/7$/.test(url) && options.method === 'GET') ||
      url.includes('/check-runs') ||
      url.includes('/statuses') ||
      url.includes('/reviews') ||
      url.endsWith('/graphql')
        ? wait(url, options)
        : open(url, options)
    expect((await invoke([...openArgs, '--wait'], api)).exitCode).toBe(0)
  })
})

describe('template section safety', () => {
  it.each([
    '## Summary\n',
    '## Summary\n<!-- sdlc:pr v1 -->\n### Proof links\n',
    'Before\n<!-- sdlc:pr v1 -->old<!-- /sdlc:pr -->\nAfter',
  ])('is idempotent and preserves external prose', template => {
    const first = renderBody(template, 'JAM-335', ['REQ-TOOLS-02'], [])
    expect(renderBody(first, 'JAM-335', ['REQ-TOOLS-02'], [])).toBe(first)
    expect(first.match(/<!-- sdlc:pr v1 -->/g)).toHaveLength(1)
    if (template.includes('### Proof links')) expect(first).toContain('### Proof links')
  })
  it.each(['<!-- /sdlc:pr -->', '<!-- sdlc:pr v1 --><!-- sdlc:pr v1 -->', '<!-- /sdlc:pr --><!-- sdlc:pr v1 -->'])(
    'rejects malformed marker pairs',
    template => {
      expect(() => renderBody(template, 'JAM-335', ['REQ-TOOLS-02'], [])).toThrow('template markers')
    },
  )
})

describe('REQ-TOOLS-03 AC-1 fail-closed shepherd', () => {
  it.each([
    ['pending', 3],
    ['red', 1],
    ['green-unresolved', 1],
    ['green-resolved', 0],
  ])('%s returns %i', async (state, code) => {
    const result = await invoke(['shepherd', '7', '--timeout', '0'], waitNetwork(await fixture(state)))
    expect(result.exitCode).toBe(code)
    expect(dig(result.data, 'checks')).toHaveLength(1)
  })

  it.each(['cancelled', 'timed_out', 'stale', 'action_required', 'startup_failure', 'unknown', null])(
    'does not pass conclusion %j',
    async conclusion => {
      const state = await fixture('green-resolved')
      required(state.check_runs[0]).conclusion = conclusion
      expect((await invoke(['shepherd', '7', '--timeout', '0'], waitNetwork(state))).exitCode).toBe(1)
    },
  )
  it.each(['success', 'neutral', 'skipped'])('accepts conclusion %s', async conclusion => {
    const state = await fixture('green-resolved')
    required(state.check_runs[0]).conclusion = conclusion
    expect((await invoke(['shepherd', '7'], waitNetwork(state))).exitCode).toBe(0)
  })

  it('does not pass zero checks', async () => {
    expect(
      (await invoke(['shepherd', '7', '--timeout', '0'], waitNetwork({ check_runs: [], resolved: true }))).exitCode,
    ).toBe(3)
  })

  it('polls deterministically from pending to green', async () => {
    let now = 0
    let polls = 0
    const api = waitNetwork(await fixture('green-resolved'), {
      request: ({ path }) => {
        if (path.endsWith('/check-runs') && ++polls === 1)
          return reply({ check_runs: [{ name: 'gate', status: 'queued', conclusion: null }] })
        return undefined
      },
    })
    const sleep = vi.fn((ms: number) => {
      now += ms
      return Promise.resolve()
    })
    expect(
      (await invoke(['shepherd', '7', '--timeout', '2', '--interval', '1'], api, { now: () => now, sleep })).exitCode,
    ).toBe(0)
    expect(sleep).toHaveBeenCalledExactlyOnceWith(1000)
  })

  it('does not certify a changed head', async () => {
    let gets = 0
    const api = waitNetwork(await fixture('green-resolved'), {
      request: ({ path }) =>
        path.endsWith('/pulls/7') ? reply(openPr({ head: { sha: ++gets % 2 ? head : other } })) : undefined,
    })
    expect((await invoke(['shepherd', '7', '--timeout', '0'], api)).exitCode).toBe(3)
  })

  it('paginates check runs and fails on a red check on page 2', async () => {
    const api = waitNetwork(await fixture('green-resolved'), {
      request: ({ path, search }) => {
        if (path.endsWith('/check-runs'))
          return reply({
            check_runs:
              search.get('page') === '1'
                ? Array.from({ length: 100 }, (_, i) => ({
                    name: `check-${String(i)}`,
                    status: 'completed',
                    conclusion: 'success',
                  }))
                : [{ name: 'red', status: 'completed', conclusion: 'failure' }],
          })
        return undefined
      },
    })
    const result = await invoke(['shepherd', '7'], api)
    expect(result.exitCode).toBe(1)
    expect(dig(result.data, 'checks')).toHaveLength(101)
  })

  it('paginates review threads and fails on an unresolved thread on page 2', async () => {
    const api = waitNetwork(await fixture('green-resolved'), {
      request: ({ path, body }) => {
        if (path === '/graphql')
          return reply({
            data: {
              repository: {
                pullRequest: {
                  reviewThreads: dig(body, 'variables', 'cursor')
                    ? { nodes: [thread(false)], pageInfo: { hasNextPage: false } }
                    : { nodes: [thread(true)], pageInfo: { hasNextPage: true, endCursor: 'next' } },
                },
              },
            },
          })
        return undefined
      },
    })
    expect((await invoke(['shepherd', '7'], api)).exitCode).toBe(1)
    expect(api.mock.calls.filter(([url]) => url.endsWith('/graphql'))).toHaveLength(2)
  })

  it.each([{ errors: [{ message: 'SECRET' }] }, { data: {} }, { data: { repository: { pullRequest: null } } }])(
    'fails closed on partial/error GraphQL payload',
    async payload => {
      const api = waitNetwork(await fixture('green-resolved'), {
        request: ({ path }) => (path === '/graphql' ? reply(payload) : undefined),
      })
      const result = await invoke(['shepherd', '7'], api)
      expect(result.exitCode).toBe(1)
      expect(JSON.stringify(result)).not.toContain('SECRET')
    },
  )

  it('READY names status and empty outstanding list', async () => {
    const result = await invoke(['shepherd', '7'], waitNetwork(await fixture('green-resolved')))
    expect(result.data).toMatchObject({
      status: 'READY',
      outstanding: { failedChecks: [], pendingChecks: [], threads: [], conflict: false, changesRequested: [] },
    })
  })

  it('names failed checks', async () => {
    const result = await invoke(['shepherd', '7'], waitNetwork(await fixture('red')))
    expect(result.exitCode).toBe(1)
    expect(result.errors[0]).toContain('failed checks: gate')
    expect(result.data).toMatchObject({ status: 'NOT READY', outstanding: { failedChecks: ['gate'] } })
  })

  it('links unresolved threads', async () => {
    const result = await invoke(['shepherd', '7'], waitNetwork(await fixture('green-unresolved')))
    expect(result.exitCode).toBe(1)
    expect(result.errors[0]).toContain('https://github.com/owner/repo/pull/7#discussion_r1 (unresolved)')
  })

  it('fails a resolved thread nobody replied to, but accepts one the author opened', async () => {
    const unreplied = waitNetwork(await fixture('green-resolved'), {
      request: ({ path }) =>
        path === '/graphql'
          ? reply({
              data: {
                repository: {
                  pullRequest: { reviewThreads: { nodes: [thread(true, [], 3)], pageInfo: { hasNextPage: false } } },
                },
              },
            })
          : undefined,
    })
    const result = await invoke(['shepherd', '7'], unreplied)
    expect(result.exitCode).toBe(1)
    expect(result.errors[0]).toContain('discussion_r3 (no reply)')
    const own = {
      isResolved: true,
      comments: { nodes: [{ url: 'https://github.com/owner/repo/pull/7#discussion_r4', author: { login: 'author' } }] },
    }
    const authored = waitNetwork(await fixture('green-resolved'), {
      request: ({ path }) =>
        path === '/graphql'
          ? reply({
              data: {
                repository: { pullRequest: { reviewThreads: { nodes: [own], pageInfo: { hasNextPage: false } } } },
              },
            })
          : undefined,
    })
    expect((await invoke(['shepherd', '7'], authored)).exitCode).toBe(0)
  })

  it.each([[{ mergeable: false, mergeable_state: 'dirty' }], [{ mergeable: null, mergeable_state: 'dirty' }]])(
    'reports merge conflict %j',
    async extra => {
      const result = await invoke(
        ['shepherd', '7'],
        waitNetwork(await fixture('green-resolved'), {
          request: ({ path }) => (path.endsWith('/pulls/7') ? reply(openPr(extra)) : undefined),
        }),
      )
      expect(result.exitCode).toBe(1)
      expect(result.errors[0]).toContain('merge conflict')
      expect(result.data).toMatchObject({ outstanding: { conflict: true } })
    },
  )

  it('treats unknown mergeability as pending, then READY once computed', async () => {
    expect(
      (
        await invoke(
          ['shepherd', '7', '--timeout', '0'],
          waitNetwork(await fixture('green-resolved'), {
            request: ({ path }) =>
              path.endsWith('/pulls/7') ? reply(openPr({ mergeable: null, mergeable_state: 'unknown' })) : undefined,
          }),
        )
      ).exitCode,
    ).toBe(3)
    let now = 0
    let gets = 0
    const api = waitNetwork(await fixture('green-resolved'), {
      request: ({ path }) =>
        path.endsWith('/pulls/7') ? reply(openPr(++gets <= 2 ? { mergeable: null } : {})) : undefined,
    })
    expect(
      (
        await invoke(['shepherd', '7', '--timeout', '5', '--interval', '1'], api, {
          now: () => now,
          sleep: ms =>
            Promise.resolve().then(() => {
              now += ms
            }),
        })
      ).exitCode,
    ).toBe(0)
  })

  const review = (login: string, state: string) => ({ user: { login }, state })
  it('reports reviewers with changes requested', async () => {
    const api = waitNetwork(await fixture('green-resolved'), {
      request: ({ path }) =>
        path.endsWith('/reviews')
          ? reply([review('alice', 'CHANGES_REQUESTED'), review('bob', 'APPROVED'), review('carol', 'COMMENTED')])
          : undefined,
    })
    const result = await invoke(['shepherd', '7'], api)
    expect(result.exitCode).toBe(1)
    expect(result.errors[0]).toContain('changes requested by: alice')
    expect(result.errors[0]).not.toContain('bob')
  })

  it.each([['APPROVED'], ['DISMISSED']])(
    'later %s clears an earlier changes-requested review; COMMENTED does not',
    async state => {
      const clear = waitNetwork(await fixture('green-resolved'), {
        request: ({ path }) =>
          path.endsWith('/reviews') ? reply([review('alice', 'CHANGES_REQUESTED'), review('alice', state)]) : undefined,
      })
      expect((await invoke(['shepherd', '7'], clear)).exitCode).toBe(0)
      const kept = waitNetwork(await fixture('green-resolved'), {
        request: ({ path }) =>
          path.endsWith('/reviews')
            ? reply([review('alice', 'CHANGES_REQUESTED'), review('alice', 'COMMENTED')])
            : undefined,
      })
      expect((await invoke(['shepherd', '7'], kept)).exitCode).toBe(1)
    },
  )

  it('reports every outstanding reason together', async () => {
    const api = waitNetwork(await fixture('red'), {
      request: ({ path }) =>
        path.endsWith('/pulls/7')
          ? reply(openPr({ mergeable: false, mergeable_state: 'dirty' }))
          : path.endsWith('/reviews')
            ? reply([review('alice', 'CHANGES_REQUESTED')])
            : path === '/graphql'
              ? reply({
                  data: {
                    repository: {
                      pullRequest: { reviewThreads: { nodes: [thread(false)], pageInfo: { hasNextPage: false } } },
                    },
                  },
                })
              : undefined,
    })
    const result = await invoke(['shepherd', '7'], api)
    for (const part of [
      'failed checks: gate',
      'merge conflict',
      'discussion_r1 (unresolved)',
      'changes requested by: alice',
    ])
      expect(result.errors[0]).toContain(part)
  })

  it('paginates reviews', async () => {
    const api = waitNetwork(await fixture('green-resolved'), {
      request: ({ path, search }) =>
        path.endsWith('/reviews')
          ? reply(
              search.get('page') === '1'
                ? Array.from({ length: 100 }, () => review('bob', 'APPROVED'))
                : [review('alice', 'CHANGES_REQUESTED')],
            )
          : undefined,
    })
    expect((await invoke(['shepherd', '7'], api)).exitCode).toBe(1)
  })

  it('the old wait subcommand is gone: usage error, no I/O', async () => {
    const api = network(() => {
      throw new Error('must not request')
    })
    expect((await invoke(['wait', '7'], api)).exitCode).toBe(2)
    expect(api).not.toHaveBeenCalled()
  })

  it('honors latest legacy commit status, not historical failures', async () => {
    const api = waitNetwork(await fixture('green-resolved'), {
      request: ({ path }) =>
        path.endsWith('/statuses')
          ? reply([
              { context: 'legacy', state: 'success' },
              { context: 'legacy', state: 'failure' },
            ])
          : undefined,
    })
    const result = await invoke(['shepherd', '7'], api)
    expect(result.exitCode).toBe(0)
    expect(dig(result.data, 'checks')).toHaveLength(2)
  })

  it.each(['pending', 'failure', 'error'])('honors non-green legacy commit status %s', async state => {
    const api = waitNetwork(await fixture('green-resolved'), {
      request: ({ path }) => (path.endsWith('/statuses') ? reply([{ context: 'legacy', state }]) : undefined),
    })
    expect((await invoke(['shepherd', '7', '--timeout', '0'], api)).exitCode).toBe(state === 'pending' ? 3 : 1)
  })
})

describe('REQ-SDLC-07 AC-2 PR contract, credentials and errors', () => {
  it.each([
    [],
    ['merge'],
    ['shepherd'],
    ['shepherd', '0'],
    ['shepherd', '7', '--timeout', '-1'],
    ['shepherd', '7', '--interval', '0'],
    ['open'],
    [...openArgs, '--wat'],
    [...openArgs, '--base'],
    [...openArgs, '--ticket', 'JAM-1'],
  ])('rejects usage %j before I/O', async (...args) => {
    const api = network(() => {
      throw new Error('must not request')
    })
    expect((await invoke(args, api)).exitCode).toBe(2)
    expect(api).not.toHaveBeenCalled()
  })

  it.each([
    ['green-resolved', 0],
    ['pending', 3],
    ['red', 1],
  ])('router emits one JSON envelope for %s', async (state, code) => {
    let stdout = ''
    let stderr = ''
    const api = waitNetwork(await fixture(state))
    const exit = await runCli(['pr', 'shepherd', '7', '--timeout', '0', '--json'], {
      cwd,
      env: ctx.env,
      stdout: text => {
        stdout += text
      },
      stderr: text => {
        stderr += text
      },
      loadCommand: () =>
        Promise.resolve({
          run: (args: string[], context: CommandContext) =>
            run(args, context, { git, fetchImpl: asFetch(api), readTokenFile: missingToken }),
        }),
    })
    expect(exit).toBe(code)
    expect(stdout.trim().split('\n')).toHaveLength(1)
    expect(JSON.parse(stdout)).toMatchObject({ ok: code === 0, command: 'pr', data: { number: 7 } })
    expect(stderr).toBe('')
    expect(stdout).not.toContain('stub-token')
  })

  it('human output includes per-check table and pending diagnostic', async () => {
    let stdout = ''
    let stderr = ''
    const api = waitNetwork(await fixture('pending'))
    const exit = await runCli(['pr', 'shepherd', '7', '--timeout', '0'], {
      cwd,
      env: ctx.env,
      stdout: text => {
        stdout += text
      },
      stderr: text => {
        stderr += text
      },
      loadCommand: () =>
        Promise.resolve({
          run: (args: string[], context: CommandContext) =>
            run(args, context, { git, fetchImpl: asFetch(api), readTokenFile: missingToken }),
        }),
    })
    expect(exit).toBe(3)
    expect(dig(dig(parseJson(stdout), 'checks'), '0', 'name')).toBe('gate')
    expect(stderr).toContain('pending at timeout')
  })

  it('uses token file ahead of GH_TOKEN, fallback only when absent', async () => {
    expect(await readToken(ctx.env, () => Promise.resolve('file-token\n'))).toBe('file-token')
    expect(await readToken(ctx.env, missingToken)).toBe('stub-token')
    await expect(readToken(ctx.env, () => Promise.resolve(''))).rejects.toThrow('required')
    await expect(
      readToken(ctx.env, () =>
        Promise.resolve().then(() => {
          throw new Error('SECRET')
        }),
      ),
    ).rejects.toThrow('Cannot read worker token')
    await expect(readToken({}, missingToken)).rejects.toThrow('required')
  })

  it('sanitizes API transport errors, HTTP error payloads and malformed JSON', async () => {
    for (const fetchImpl of [
      () => Promise.reject(new Error('SECRET')),
      () => Promise.resolve(reply({ message: 'SECRET' }, 401)),
      () => Promise.resolve(new Response('SECRET')),
    ]) {
      const result = await invoke(['shepherd', '7'], fetchImpl)
      expect(result.exitCode).toBe(1)
      expect(JSON.stringify(result)).not.toContain('SECRET')
    }
  })

  it('rejects caller-controlled API origins before fetching', async () => {
    const fetchImpl = vi.fn()
    const api = createGitHub({ token: 'stub-token', fetchImpl })
    await expect(api.request('GET', '//evil.invalid')).rejects.toThrow('Invalid GitHub API path')
    expect(fetchImpl).not.toHaveBeenCalled()
  })
})
