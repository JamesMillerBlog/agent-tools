// @ts-check
import { readFile } from 'node:fs/promises'

export class GitHubError extends Error {
  /** @param {string} message @param {number} [status] */
  constructor(message, status = 0) { super(message); this.status = status }
}

/** Token file takes precedence. Never return upstream or credential error text.
 * @param {NodeJS.ProcessEnv} env
 * @param {(path: string, encoding: 'utf8') => Promise<string>} [read]
 */
export async function readToken(env, read = readFile) {
  let token
  try { token = String(await read('/run/sdlc/token', 'utf8')).trim() } catch (error) {
    if (!error || typeof error !== 'object' || !('code' in error) || error.code !== 'ENOENT') {
      throw new GitHubError('Cannot read worker token file')
    }
    token = env.GH_TOKEN?.trim()
  }
  if (!token || /\s/.test(token)) throw new GitHubError('A worker token file or GH_TOKEN is required')
  return token
}

/** Installation credentials only: never fall back to a human environment login.
 * @param {(path: string, encoding: 'utf8') => Promise<string>} [read]
 */
export async function readAppToken(read = readFile) {
  let token
  try { token = await readToken({}, read) } catch {
    throw new GitHubError('Container app token required at /run/sdlc/token; no human login fallback')
  }
  if (!/^ghs_[A-Za-z0-9_]+$/.test(token)) throw new GitHubError('Container token must be a GitHub App installation token')
  return token
}

/** Fixed GitHub origin prevents credentials following caller-controlled URLs.
 * @param {{token: string, fetchImpl?: typeof fetch}} options
 */
export function createGitHub({ token, fetchImpl = fetch }) {
  /** @param {string} method @param {string} path @param {unknown} [body] @returns {Promise<any>} */
  async function request(method, path, body) {
    if (!/^\/(repos\/|graphql$)/.test(path)) throw new GitHubError('Invalid GitHub API path')
    let response
    try {
      response = await fetchImpl(`https://api.github.com${path}`, {
        method, redirect: 'error', signal: AbortSignal.timeout(30_000),
        headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`,
          'X-GitHub-Api-Version': '2022-11-28', 'Content-Type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })
    } catch { throw new GitHubError('GitHub request failed') }
    if (!response.ok) throw new GitHubError(`GitHub request failed (HTTP ${response.status})`, response.status)
    try { return await response.json() } catch { throw new GitHubError('Invalid GitHub response') }
  }
  /** @param {string} path @param {string | null} [key] @returns {Promise<any[]>} */
  async function pages(path, key = null) {
    const result = []
    for (let page = 1; page <= 1000; page++) {
      const data = await request('GET', `${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`)
      const items = key ? data?.[key] : data
      if (!Array.isArray(items)) throw new GitHubError('Incomplete GitHub list response')
      result.push(...items)
      if (items.length < 100) return result
    }
    throw new GitHubError('GitHub pagination limit exceeded')
  }
  /** @param {string} owner @param {string} name @param {number} number */
  async function reviewThreads(owner, name, number, detailed = false) {
    const threads = []
    let cursor = null
    const seen = new Set()
    for (let page = 0; page < 1000; page++) {
      const data = await request('POST', '/graphql', {
        query: `query($owner:String!,$name:String!,$number:Int!,$cursor:String) {
          repository(owner:$owner,name:$name) { pullRequest(number:$number) {
            reviewThreads(first:100,after:$cursor) { nodes { ${detailed ? 'id path line isOutdated' : ''} isResolved comments(first:100) { nodes { ${detailed ? 'id databaseId body' : ''} url author { login } } ${detailed ? 'pageInfo { hasNextPage endCursor }' : ''} } } pageInfo { hasNextPage endCursor } }
          } }
        }`, variables: { owner, name, number, cursor },
      })
      const connection = data?.data?.repository?.pullRequest?.reviewThreads
      if (data?.errors?.length || !Array.isArray(connection?.nodes) ||
          typeof connection?.pageInfo?.hasNextPage !== 'boolean' ||
          connection.nodes.some((/** @type {any} */ node) => typeof node?.isResolved !== 'boolean' || !Array.isArray(node?.comments?.nodes) ||
            node.comments.nodes.some((/** @type {any} */ comment) => typeof comment?.url !== 'string'))) {
        throw new GitHubError('Incomplete GitHub review thread response')
      }
      if (detailed) for (const thread of connection.nodes) {
        if (typeof thread.id !== 'string' || !thread.id || typeof thread.path !== 'string' ||
            !(thread.line === null || Number.isSafeInteger(thread.line)) || typeof thread.isOutdated !== 'boolean') {
          throw new GitHubError('Incomplete GitHub review thread metadata')
        }
        // Replies and deduplication must see EVERY comment, not only the first 100.
        let comments = thread.comments
        const commentCursors = new Set()
        for (let commentPage = 0; ; commentPage++) {
          if (typeof comments?.pageInfo?.hasNextPage !== 'boolean' || !Array.isArray(comments?.nodes) ||
              comments.nodes.some((/** @type {any} */ c) => typeof c?.id !== 'string' ||
                !Number.isSafeInteger(c?.databaseId) || typeof c?.body !== 'string' || typeof c?.url !== 'string')) {
            throw new GitHubError('Incomplete GitHub review comments')
          }
          if (!comments.pageInfo.hasNextPage) break
          const after = comments.pageInfo.endCursor
          if (commentPage >= 999 || typeof after !== 'string' || !after || commentCursors.has(after)) {
            throw new GitHubError('Invalid GitHub comment pagination')
          }
          commentCursors.add(after)
          const next = await request('POST', '/graphql', {
            query: `query($id:ID!,$cursor:String!) { node(id:$id) { ... on PullRequestReviewThread {
              comments(first:100,after:$cursor) { nodes { id databaseId body url author { login } } pageInfo { hasNextPage endCursor } }
            } } }`, variables: { id: thread.id, cursor: after },
          })
          if (next?.errors?.length) throw new GitHubError('GitHub review comments query failed')
          comments = next?.data?.node?.comments
          if (!Array.isArray(comments?.nodes)) throw new GitHubError('Incomplete GitHub review comments')
          thread.comments.nodes.push(...comments.nodes)
        }
      }
      threads.push(...connection.nodes)
      if (!connection.pageInfo.hasNextPage) return threads
      cursor = connection.pageInfo.endCursor
      if (typeof cursor !== 'string' || !cursor || seen.has(cursor)) throw new GitHubError('Invalid GitHub review pagination')
      seen.add(cursor)
    }
    throw new GitHubError('GitHub pagination limit exceeded')
  }
  /** @param {string} repo @param {number} number */
  const reviews = (repo, number) => pages(`/repos/${repo}/pulls/${number}/reviews`)
  return { request, pages, reviewThreads, reviews }
}
