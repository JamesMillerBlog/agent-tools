// @ts-check
import { describe, expect, it } from 'vitest'
import { watchToken } from '../src/lib/refresh-watch.js'

/** @param {{expiresIn?: number, failuresBefore?: number, aliveFor?: number}} [o] */
function harness({ expiresIn = 60 * 60_000, failuresBefore = 0, aliveFor = 4 * 3600_000 } = {}) {
  let clock = 1_000_000
  const start = clock
  let failed = 0
  const refreshAt = /** @type {number[]} */ ([])
  const logs = /** @type {string[]} */ ([])
  return {
    refreshAt, logs, start,
    options: {
      now: () => clock,
      sleep: async (/** @type {number} */ ms) => { clock += ms },
      alive: async () => clock - start < aliveFor,
      log: (/** @type {string} */ message) => { logs.push(message) },
      refreshOnce: async () => {
        if (failed < failuresBefore) { failed++; throw new Error('TOKEN_SENTINEL mint failed') }
        refreshAt.push(clock - start)
        return { token_expires_at: new Date(clock + expiresIn).toISOString() }
      },
    },
  }
}

describe('JAM-355 host token watcher (long runs survive the 1 hour App token)', () => {
  it('refreshes about every 50 minutes (10 minutes before expiry) for 4 hours', async () => {
    const h = harness()
    const result = await watchToken(h.options)
    expect(result.stopped).toBe('container gone')
    expect(h.refreshAt.length).toBeGreaterThanOrEqual(4)
    // Every gap stays well under the 60 minute lifetime: the token never lapses.
    const points = [0, ...h.refreshAt]
    for (let i = 1; i < points.length; i++) expect(points[i] - points[i - 1]).toBeLessThan(55 * 60_000)
  })

  it('retries after a failure, then continues; old token stays until replaced', async () => {
    const h = harness({ failuresBefore: 2 })
    const result = await watchToken(h.options)
    expect(result.refreshes).toBeGreaterThan(2)
    expect(h.logs.filter(line => line.startsWith('refresh failed'))).toHaveLength(2)
  })

  it('gives up after repeated failures and never logs error text', async () => {
    const h = harness({ failuresBefore: 99 })
    const result = await watchToken({ ...h.options, maxFailures: 3 })
    expect(result).toEqual({ stopped: 'failures', refreshes: 0 })
    expect(h.logs.join('\n')).not.toContain('TOKEN_SENTINEL')
  })

  it('stops as soon as the container is gone', async () => {
    const h = harness({ aliveFor: 1 })
    expect(await watchToken(h.options)).toEqual({ stopped: 'container gone', refreshes: 0 })
  })
})

describe('JAM-355 token consumers read the file on every call', () => {
  it('gh shim exports the current /run/sdlc/token per invocation and git helpers cat it', async () => {
    const { readFile } = await import('node:fs/promises')
    const shim = await readFile(new URL('../image/gh-shim', import.meta.url), 'utf8')
    expect(shim).toContain('GH_TOKEN=$(cat /run/sdlc/token); export GH_TOKEN')
    const recipe = await readFile(new URL('../src/commands/recipe.js', import.meta.url), 'utf8')
    expect(recipe.match(/cat \/run\/sdlc\/token/g)?.length).toBeGreaterThanOrEqual(2)
    const github = await readFile(new URL('../src/lib/github.js', import.meta.url), 'utf8')
    expect(github).toContain("read('/run/sdlc/token'")
  })
})
