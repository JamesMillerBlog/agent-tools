import { readFile } from 'node:fs/promises'

export class GitHubError extends Error {
  readonly status: number
  constructor(message: string, status = 0) { super(message); this.status = status }
}

/** Token file takes precedence. Never return upstream or credential error text. */
export async function readToken(
  env: NodeJS.ProcessEnv,
  read: (path: string, encoding: 'utf8') => Promise<string> = readFile,
): Promise<string> {
  let token: string | undefined
  try { token = String(await read('/run/sdlc/token', 'utf8')).trim() } catch (error) {
    if (!error || typeof error !== 'object' || !('code' in error) || error.code !== 'ENOENT') {
      throw new GitHubError('Cannot read worker token file')
    }
    token = env.GH_TOKEN?.trim()
  }
  if (!token || /\s/.test(token)) throw new GitHubError('A worker token file or GH_TOKEN is required')
  return token
}

export type ReviewComment = { url: string; author?: { login?: string } | null }
export type ReviewThread = { isResolved: boolean; comments: { nodes: ReviewComment[] } }

/** Walk plain-object keys; anything that is not an object ends the walk with undefined. */
function get(value: unknown, ...keys: string[]): unknown {
  let current = value
  for (const key of keys) {
    if (!current || typeof current !== 'object') return undefined
    current = Reflect.get(current, key)
  }
  return current
}

function isReviewThread(node: unknown): node is ReviewThread {
  const comments = get(node, 'comments', 'nodes')
  return typeof get(node, 'isResolved') === 'boolean' && Array.isArray(comments) &&
    comments.every(comment => typeof get(comment, 'url') === 'string')
}

/** Fixed GitHub origin prevents credentials following caller-controlled URLs. */
export function createGitHub({ token, fetchImpl = fetch }: { token: string; fetchImpl?: typeof fetch }) {
  async function request(method: string, path: string, body?: unknown): Promise<unknown> {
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
  async function pages(path: string, key: string | null = null): Promise<unknown[]> {
    const result: unknown[] = []
    for (let page = 1; page <= 1000; page++) {
      const data = await request('GET', `${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`)
      const items = key ? get(data, key) : data
      if (!Array.isArray(items)) throw new GitHubError('Incomplete GitHub list response')
      result.push(...items)
      if (items.length < 100) return result
    }
    throw new GitHubError('GitHub pagination limit exceeded')
  }
  async function reviewThreads(owner: string, name: string, number: number): Promise<ReviewThread[]> {
    const threads: ReviewThread[] = []
    let cursor: string | null = null
    const seen = new Set<string>()
    for (let page = 0; page < 1000; page++) {
      const data = await request('POST', '/graphql', {
        query: `query($owner:String!,$name:String!,$number:Int!,$cursor:String) {
          repository(owner:$owner,name:$name) { pullRequest(number:$number) {
            reviewThreads(first:100,after:$cursor) { nodes { isResolved comments(first:100) { nodes { url author { login } } } } pageInfo { hasNextPage endCursor } }
          } }
        }`, variables: { owner, name, number, cursor },
      })
      const connection = get(data, 'data', 'repository', 'pullRequest', 'reviewThreads')
      const errors = get(data, 'errors')
      const nodes = get(connection, 'nodes')
      const hasNextPage = get(connection, 'pageInfo', 'hasNextPage')
      if (((Array.isArray(errors) || typeof errors === 'string') && errors.length > 0) || !Array.isArray(nodes) ||
          typeof hasNextPage !== 'boolean' || !nodes.every(isReviewThread)) {
        throw new GitHubError('Incomplete GitHub review thread response')
      }
      threads.push(...nodes)
      if (!hasNextPage) return threads
      const next = get(connection, 'pageInfo', 'endCursor')
      if (typeof next !== 'string' || !next || seen.has(next)) throw new GitHubError('Invalid GitHub review pagination')
      cursor = next
      seen.add(next)
    }
    throw new GitHubError('GitHub pagination limit exceeded')
  }
  const reviews = (repo: string, number: number) => pages(`/repos/${repo}/pulls/${number}/reviews`)
  return { request, pages, reviewThreads, reviews }
}
