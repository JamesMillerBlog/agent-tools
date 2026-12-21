import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { run } from '../src/commands/pr.js'
import { APP_LOGIN } from '../src/lib/attest.js'
import { existingReply, isAppAuthor, normalizeBotLogin, postReply, replyMarker } from '../src/lib/pr-threads.js'

const response = data => new Response(JSON.stringify(data))
const connection = nodes => ({ nodes, pageInfo: { hasNextPage: false, endCursor: null } })
const comment = (id, body = 'Please fix input validation.', login = 'reviewer') => ({ id: `PRRC_${id}`, databaseId: id, body, url: `https://github.com/JamesMillerBlog/agent-tools/pull/7#discussion_r${id}`, author: { login } })
const thread = () => ({ id: 'PRRT_one', path: 'src/example.js', line: 12, isResolved: false, isOutdated: false, comments: connection([comment(11)]) })
let cwd, ctx, state, fetchImpl, deps
beforeEach(async () => {
  cwd = await mkdtemp(join(tmpdir(), 'pr-threads-'))
  ctx = { cwd, env: { GH_TOKEN: 'human-token' }, json: true, stdout: vi.fn(), stderr: vi.fn() }
  state = { threads: [thread()], mutations: [], reads: [], failAfterPost: false, credential: 'ghs_test_installation' }
  fetchImpl = vi.fn(async (url, options) => {
    expect(options.headers.Authorization === `Bearer ${state.credential}`).toBe(true)
    expect(options.redirect).toBe('error')
    const path = new URL(url).pathname
    const body = options.body && JSON.parse(options.body)
    if (path !== '/graphql') throw new Error(`Unexpected request ${path}`)
    if (body.query.includes('mutation')) {
      state.mutations.push(body)
      if (body.query.includes('addPullRequestReviewThreadReply')) {
        const c = comment(22, body.variables.body, APP_LOGIN)
        state.threads[0].comments.nodes.push(c)
        if (state.failAfterPost) { state.failAfterPost = false; throw new Error('response lost') }
        return response({ data: { addPullRequestReviewThreadReply: { comment: c } } })
      }
      if (body.query.includes('resolveReviewThread')) {
        state.threads[0].isResolved = true
        return response({ data: { resolveReviewThread: { thread: { id: 'PRRT_one', isResolved: true } } } })
      }
      throw new Error('Unexpected mutation')
    }
    state.reads.push(body)
    return response({ data: { repository: { pullRequest: { reviewThreads: connection(state.threads) } } } })
  })
  deps = { fetchImpl, git: async () => 'git@github.com:JamesMillerBlog/agent-tools.git', readTokenFile: async () => state.credential, privacy: vi.fn(async () => {}) }
  await writeFile(join(cwd, 'reply.md'), 'Fixed input validation in ce5d372; regression tests now pass.\n')
})
afterEach(async () => { await rm(cwd, { recursive: true, force: true }) })
const invoke = args => run(args, ctx, deps)
const replyArgs = id => ['reply', '7', '--thread', id, '--body-file', 'reply.md']

describe('app-only review thread CLI', () => {
  it('lists thread metadata without mutations', async () => {
    const result = await invoke(['threads', '7'])
    expect(result.exitCode).toBe(0)
    expect(result.data.threads).toEqual([expect.objectContaining({ id: 'PRRT_one', path: 'src/example.js', line: 12, resolved: false, outdated: false, author: 'reviewer', snippet: 'Please fix input validation.' })])
    expect(state.mutations).toEqual([])
  })
  it.each(['PRRT_one', 'PRRC_11', '11'])('replies by thread or comment %s and deduplicates retries across identifiers', async id => {
    expect((await invoke(replyArgs(id))).exitCode).toBe(0)
    const retry = await invoke(replyArgs('PRRT_one'))
    expect(retry.exitCode).toBe(0)
    expect(retry.data.reused).toBe(true)
    expect(state.mutations).toHaveLength(1)
    expect(state.mutations[0].query).toContain('addPullRequestReviewThreadReply')
    expect(state.mutations[0].variables.threadId).toBe('PRRT_one')
    expect(state.mutations[0].variables.body).toContain('Fixed input validation in ce5d372')
    expect(deps.privacy).toHaveBeenCalled()
  })
  it('deduplicates a retry after a lost mutation response', async () => {
    state.failAfterPost = true
    expect((await invoke(replyArgs('PRRT_one'))).exitCode).toBe(1)
    expect((await invoke(replyArgs('PRRT_one'))).exitCode).toBe(0)
    expect(state.mutations).toHaveLength(1)
  })
  it('does not trust a copied marker posted by another author', async () => {
    await invoke(replyArgs('PRRT_one'))
    state.threads[0].comments.nodes[1].author.login = 'someone-else'
    expect((await invoke(replyArgs('PRRT_one'))).exitCode).toBe(0)
    expect(state.mutations).toHaveLength(2)
  })
  it('posts different bodies separately', async () => {
    await invoke(replyArgs('PRRT_one'))
    await writeFile(join(cwd, 'reply.md'), 'Added another regression test for the empty input case.')
    expect((await invoke(replyArgs('PRRT_one'))).exitCode).toBe(0)
    expect(state.mutations).toHaveLength(2)
  })
  it('resolves owned thread and prints confirmed resolved state; retry is read-only', async () => {
    const result = await invoke(['resolve', '7', '--thread', 'PRRT_one'])
    expect(result.exitCode).toBe(0)
    expect(result.data).toMatchObject({ thread: 'PRRT_one', resolved: true })
    expect((await invoke(['resolve', '7', '--thread', 'PRRT_one'])).exitCode).toBe(0)
    expect(state.mutations).toHaveLength(1)
  })
  it.each(['reply', 'resolve'])('refuses foreign thread before %s mutation', async action => {
    const args = action === 'reply' ? replyArgs('PRRT_foreign') : ['resolve', '7', '--thread', 'PRRT_foreign']
    expect((await invoke(args)).exitCode).toBe(2)
    expect(state.mutations).toEqual([])
  })
  it.each(['', '  ', 'TODO', '**TBD**', '...', '<!-- fixed -->', 'N/A', 'placeholder'])('refuses empty/placeholder body %j before token/network work', async body => {
    await writeFile(join(cwd, 'reply.md'), body)
    deps.readTokenFile = vi.fn(async () => { throw new Error('must not read') })
    expect((await invoke(replyArgs('PRRT_one'))).exitCode).toBe(2)
    expect(deps.readTokenFile).not.toHaveBeenCalled()
    expect(fetchImpl).not.toHaveBeenCalled()
  })
  it('refuses missing body file', async () => {
    expect((await invoke(['reply', '7', '--thread', 'PRRT_one', '--body-file', 'missing.md'])).exitCode).toBe(2)
    expect(fetchImpl).not.toHaveBeenCalled()
  })
  it.each(['merge', 'approve', 'request-changes', 'dismiss', 'review', 'edit', 'delete'])('has no %s write surface', async action => {
    expect((await invoke([action, '7'])).exitCode).toBe(2)
    expect(fetchImpl).not.toHaveBeenCalled()
  })
  it.each([
    ['reply', '7', '--thread', 'PRRT_one', '--body', 'text'],
    ['reply', '7', '--thread', 'PRRT_one'],
    ['resolve', '7', '--thread', '11'],
    ['threads', '7', '--thread', 'PRRT_one'],
    ['reply', '0', '--thread', 'PRRT_one', '--body-file', 'reply.md'],
    ['resolve', '7', '--thread', 'PRRT_one', '--thread', 'PRRT_one'],
  ])('rejects unsafe usage %j', async (...args) => {
    expect((await invoke(args)).exitCode).toBe(2)
    expect(fetchImpl).not.toHaveBeenCalled()
  })
  it.each(['reply', 'resolve', 'threads'])('refuses repo outside exact allowlist for %s', async action => {
    deps.git = async () => 'https://github.com/attacker/agent-tools.git'
    const args = action === 'reply' ? replyArgs('PRRT_one') : action === 'threads' ? [action, '7'] : [action, '7', '--thread', 'PRRT_one']
    expect((await invoke(args)).exitCode).toBe(2)
    expect(fetchImpl).not.toHaveBeenCalled()
  })
  it('allows blog repository', async () => {
    deps.git = async () => 'https://github.com/JamesMillerBlog/blog.git'
    expect((await invoke(['threads', '7'])).exitCode).toBe(0)
    expect(state.reads[0].variables.name).toBe('blog')
  })
  it.each(['threads', 'reply', 'resolve'])('accepts opaque mounted installation credentials for %s without a prefix assumption', async action => {
    // Synthetic non-ghs credential shape; never inspect or copy a live credential.
    state.credential = `fixture.v1.${'A'.repeat(80)}.opaque-installation`
    deps.readTokenFile = vi.fn(async path => {
      expect(path).toBe('/run/sdlc/token')
      return state.credential
    })
    const args = action === 'reply' ? replyArgs('PRRT_one')
      : action === 'resolve' ? [action, '7', '--thread', 'PRRT_one'] : [action, '7']
    expect((await invoke(args)).exitCode).toBe(0)
    expect(fetchImpl).toHaveBeenCalled()
    expect(ctx.env.GH_TOKEN).toBe('human-token')
  })
  it.each(['', ' ', 'credential with spaces', 'credential\nline'])('rejects empty or whitespace-bearing mounted credentials %j without network', async token => {
    deps.readTokenFile = async () => token
    expect((await invoke(['threads', '7'])).exitCode).toBe(1)
    expect(fetchImpl).not.toHaveBeenCalled()
  })
  it('never falls back to human GH_TOKEN when mounted token missing', async () => {
    deps.readTokenFile = async () => { throw Object.assign(new Error('private secret'), { code: 'ENOENT' }) }
    const result = await invoke(['threads', '7'])
    expect(result.exitCode).toBe(1)
    expect(JSON.stringify(result)).not.toContain('private secret')
    expect(fetchImpl).not.toHaveBeenCalled()
  })
  it('refuses privacy findings before mutation', async () => {
    deps.privacy = async () => { throw new Error('secret') }
    expect((await invoke(replyArgs('PRRT_one'))).exitCode).toBe(1)
    expect(state.mutations).toEqual([])
  })
  it('accepts short substantive replies rather than imposing PR summary length', async () => {
    await writeFile(join(cwd, 'reply.md'), 'Fixed.')
    expect((await invoke(replyArgs('PRRT_one'))).exitCode).toBe(0)
  })
  it('finds threads on later pages', async () => {
    const baseFetch = deps.fetchImpl
    deps.fetchImpl = async (url, options) => {
      const body = JSON.parse(options.body)
      if (!body.query.includes('mutation') && !body.variables.cursor) {
        return response({ data: { repository: { pullRequest: { reviewThreads: { nodes: [], pageInfo: { hasNextPage: true, endCursor: 'next-thread' } } } } } })
      }
      return baseFetch(url, options)
    }
    expect((await invoke(replyArgs('PRRT_one'))).exitCode).toBe(0)
  })
  it('deduplicates app reply beyond first comment page', async () => {
    await invoke(replyArgs('PRRT_one'))
    const posted = state.threads[0].comments.nodes.pop()
    state.threads[0].comments.pageInfo = { hasNextPage: true, endCursor: 'next-comment' }
    const baseFetch = deps.fetchImpl
    deps.fetchImpl = async (url, options) => {
      const body = JSON.parse(options.body)
      if (body.variables.id === 'PRRT_one') return response({ data: { node: { comments: connection([posted]) } } })
      return baseFetch(url, options)
    }
    expect((await invoke(replyArgs('PRRT_one'))).data.reused).toBe(true)
    expect(state.mutations).toHaveLength(1)
  })
  it.each(['thread', 'comment'])('fails closed on repeated %s pagination cursors', async type => {
    if (type === 'comment') state.threads[0].comments.pageInfo = { hasNextPage: true, endCursor: 'repeated' }
    deps.fetchImpl = async (_url, options) => {
      const body = JSON.parse(options.body)
      if (body.variables.id) return response({ data: { node: { comments: { ...connection([]), pageInfo: { hasNextPage: true, endCursor: 'repeated' } } } } })
      return response({ data: { repository: { pullRequest: { reviewThreads: { nodes: state.threads, pageInfo: { hasNextPage: type === 'thread', endCursor: 'repeated' } } } } } })
    }
    expect((await invoke(replyArgs('PRRT_one'))).exitCode).toBe(1)
    expect(state.mutations).toEqual([])
  })
  it.each(['reply', 'resolve'])('fails closed on %s mutation GraphQL errors', async action => {
    const baseFetch = deps.fetchImpl
    deps.fetchImpl = async (url, options) => JSON.parse(options.body).query.includes('mutation')
      ? response({ errors: [{ message: 'secret upstream text' }] }) : baseFetch(url, options)
    const result = await invoke(action === 'reply' ? replyArgs('PRRT_one') : ['resolve', '7', '--thread', 'PRRT_one'])
    expect(result.exitCode).toBe(1)
    expect(JSON.stringify(result)).not.toContain('secret upstream text')
  })
  it('refuses wrong mutation identity or unconfirmed resolution', async () => {
    const baseFetch = deps.fetchImpl
    deps.fetchImpl = async (url, options) => JSON.parse(options.body).query.includes('mutation')
      ? response({ data: { resolveReviewThread: { thread: { id: 'PRRT_other', isResolved: true } } } }) : baseFetch(url, options)
    expect((await invoke(['resolve', '7', '--thread', 'PRRT_one'])).exitCode).toBe(1)
  })
  it('fails closed on GraphQL errors', async () => {
    deps.fetchImpl = async () => response({ errors: [{ message: 'secret upstream text' }] })
    const result = await invoke(replyArgs('PRRT_one'))
    expect(result.exitCode).toBe(1)
    expect(JSON.stringify(result)).not.toContain('secret upstream text')
  })
})

describe('bot author login normalization (JAM-349)', () => {
  const botBase = 'agent-sdlc-tools'
  const botGraphql = { __typename: 'Bot', login: botBase }
  const botGraphqlSuffix = { __typename: 'Bot', login: APP_LOGIN }
  const humanSameName = { __typename: 'User', login: botBase }
  const botRest = { login: APP_LOGIN, type: 'Bot' }
  const humanRest = { login: botBase, type: 'User' }

  it('normalizes bot logins by stripping [bot] suffix', () => {
    expect(normalizeBotLogin('agent-sdlc-tools[bot]')).toBe('agent-sdlc-tools')
    expect(normalizeBotLogin('agent-sdlc-tools')).toBe('agent-sdlc-tools')
    expect(normalizeBotLogin('coderabbitai[bot]')).toBe('coderabbitai')
    expect(normalizeBotLogin('coderabbitai')).toBe('coderabbitai')
  })

  it('accepts GraphQL Bot and REST Bot identities matching APP_LOGIN, and rejects humans or untyped bare logins', () => {
    expect(isAppAuthor(botGraphql)).toBe(true)
    expect(isAppAuthor(botGraphqlSuffix)).toBe(true)
    expect(isAppAuthor(botRest)).toBe(true)
    expect(isAppAuthor({ login: APP_LOGIN })).toBe(true)
    expect(isAppAuthor({ login: botBase, type: 'Bot' })).toBe(true)

    expect(isAppAuthor(humanSameName)).toBe(false)
    expect(isAppAuthor({ __typename: 'Organization', login: botBase })).toBe(false)
    expect(isAppAuthor({ __typename: 'User', login: APP_LOGIN })).toBe(false)
    expect(isAppAuthor(humanRest)).toBe(false)
    expect(isAppAuthor({ login: botBase })).toBe(false)
    expect(isAppAuthor({ __typename: 'Bot', login: 'coderabbitai' })).toBe(false)
    expect(isAppAuthor(null)).toBe(false)
    expect(isAppAuthor(undefined)).toBe(false)
  })

  it('existingReply matches GraphQL Bot without [bot] and REST Bot with [bot], rejects User with same login', () => {
    const body = 'Fixed in abc123.'
    const marker = replyMarker('PRRT_one', body)
    const full = `${body}\n\n${marker}`

    expect(existingReply([{ id: '1', body: full, author: botGraphql }], body, marker)?.id).toBe('1')
    expect(existingReply([{ id: '2', body: full, author: botRest }], body, marker)?.id).toBe('2')
    expect(existingReply([{ id: '3', body: full, author: humanSameName }], body, marker)).toBeUndefined()
    expect(existingReply([{ id: '4', body: full, author: humanRest }], body, marker)).toBeUndefined()
    expect(existingReply([{ id: '5', body: full, author: { login: botBase } }], body, marker)).toBeUndefined()
  })

  it('postReply requests __typename and accepts GraphQL Bot login without [bot] suffix', async () => {
    const api = {
      request: vi.fn(async (_method, _path, payload) => {
        expect(payload.query).toContain('__typename')
        return { data: { addPullRequestReviewThreadReply: { comment: { id: 'PRRC_9', url: 'https://example.test/c/9', author: botGraphql } } } }
      }),
    }
    const result = await postReply(/** @type {any} */ (api), 'PRRT_one', 'hello')
    expect(result.id).toBe('PRRC_9')
  })

  it('postReply rejects a User whose login matches the bot name without [bot]', async () => {
    const api = {
      request: vi.fn(async () => ({
        data: { addPullRequestReviewThreadReply: { comment: { id: 'PRRC_9', url: 'https://example.test/c/9', author: humanSameName } } },
      })),
    }
    await expect(postReply(/** @type {any} */ (api), 'PRRT_one', 'hello')).rejects.toThrow(/app-authored/)
  })

  it('requests __typename in reviewThreads queries and deduplicates GraphQL Bot replies without [bot]', async () => {
    const body = 'Fixed input validation in ce5d372; regression tests now pass.\n'
    const marker = replyMarker('PRRT_one', body)
    state.threads[0].comments.nodes.push({
      id: 'PRRC_22',
      databaseId: 22,
      body: `${body}\n\n${marker}`,
      url: 'https://github.com/JamesMillerBlog/agent-tools/pull/7#discussion_r22',
      author: botGraphql,
    })
    const result = await invoke(replyArgs('PRRT_one'))
    expect(result.exitCode).toBe(0)
    expect(result.data.reused).toBe(true)
    expect(state.mutations).toHaveLength(0)
    expect(state.reads[0].query).toContain('__typename')
  })
})
