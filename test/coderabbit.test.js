// @ts-check
// JAM-347, REQ-TOOLS-01: deterministic CodeRabbit drip and readiness rule, tested against a fake `gh`.
import { mkdtemp, mkdir, readFile, rm, writeFile, chmod } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

// The pinned gate image has no jq; the ubuntu `test` job does, so these run there.
const HAS_JQ = spawnSync('jq', ['--version']).status === 0
const ROOT = resolve(import.meta.dirname, '..')
const NOW = Date.parse('2026-12-19T20:00:00Z') / 1000
const iso = (/** @type {number} */ minutesAgo) => new Date((NOW - minutesAgo * 60) * 1000).toISOString().replace('.000Z', 'Z')
const HEAD = 'a'.repeat(40)
const RATE = '<!-- This is an auto-generated comment: rate limited by coderabbit.ai -->\n> ## Review limit reached'

// Fake gh: graphql -> fixtures/<owner>_<name>_<n>.json, pr list -> fixtures/list_<owner>_<name>.json,
// rules API -> fixtures/rules.json (default []), pr comment -> appended to posted.log.
const FAKE_GH = `#!/usr/bin/env bash
F="$FAKE_GH_DIR"
args="$*"
case "$1 $2" in
  "api graphql")
    for a in "$@"; do case "$a" in owner=*) o=\${a#owner=};; name=*) nm=\${a#name=};; number=*) n=\${a#number=};; esac; done
    cat "$F/\${o}_\${nm}_\${n}.json" ;;
  "pr list")
    repo=""; while [ $# -gt 0 ]; do [ "$1" = -R ] && repo="$2"; shift; done
    cat "$F/list_\${repo/\\//_}.json" | jq -r '.[].number' ;;
  "pr comment") echo "$args" >> "$F/posted.log" ;;
  api*) if [ -f "$F/rules.json" ]; then cat "$F/rules.json"; else echo '[]'; fi ;;
  *) echo "fake gh: unexpected $args" >&2; exit 9 ;;
esac
`

/** @param {any} o */
function pr(o = {}) {
  const head = o.head ?? HEAD
  return { data: { repository: { pullRequest: {
    number: o.number ?? 1, state: o.state ?? 'OPEN', isDraft: o.draft ?? false, createdAt: o.createdAt ?? iso(600),
    headRefOid: head, baseRefName: 'main',
    timelineItems: { nodes: o.forcePush ? [{ createdAt: o.forcePush }] : [] },
    commits: { nodes: [{ commit: { oid: head, committedDate: o.committedAt ?? iso(500), statusCheckRollup: { contexts: { nodes: o.checks ?? [
      { __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS' },
      { __typename: 'CheckRun', name: 'CodeRabbit', status: 'COMPLETED', conclusion: 'SKIPPED' },
    ] } } } }] },
    reviewThreads: { nodes: o.threads ?? [] },
    reviews: { nodes: o.reviews ?? [] },
    comments: { nodes: o.comments ?? [] },
  } } } }
}
const req = (/** @type {number} */ minutesAgo) => ({ author: { login: 'JamesMillerBlog' }, body: '@coderabbitai review', createdAt: iso(minutesAgo) })
const rate = (/** @type {number} */ minutesAgo) => ({ author: { login: 'coderabbitai' }, body: RATE, createdAt: iso(minutesAgo) })
const crReview = (/** @type {string} */ state = 'COMMENTED', oid = HEAD) => ({ author: { login: 'coderabbitai' }, state, commit: { oid }, submittedAt: iso(1) })

/** @type {string} */ let dir
/** @type {NodeJS.ProcessEnv} */ let env
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'cr-'))
  await mkdir(join(dir, 'bin'))
  await writeFile(join(dir, 'bin/gh'), FAKE_GH)
  await chmod(join(dir, 'bin/gh'), 0o755)
  env = { PATH: `${join(dir, 'bin')}:${process.env.PATH}`, FAKE_GH_DIR: dir, CR_NOW: String(NOW) }
})
afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

const fixture = (/** @type {string} */ repo, /** @type {number} */ n, /** @type {any} */ body) => writeFile(join(dir, `${repo.replace('/', '_')}_${n}.json`), JSON.stringify(body))
const list = (/** @type {string} */ repo, /** @type {number[]} */ ns) => writeFile(join(dir, `list_${repo.replace('/', '_')}.json`), JSON.stringify(ns.map(number => ({ number }))))
const run = (/** @type {string} */ script, /** @type {string[]} */ args) => spawnSync('bash', [join(ROOT, 'bin', script), ...args], { env, encoding: 'utf8' })
const posted = async () => readFile(join(dir, 'posted.log'), 'utf8').catch(() => '')

describe.skipIf(!HAS_JQ)('pr-ready.sh', () => {
  const ready = async (/** @type {any} */ o) => { await fixture('o/r', 1, pr(o)); const r = run('pr-ready.sh', ['o/r', '1']); return { code: r.status, json: JSON.parse(r.stdout) } }

  it('ready when green and CodeRabbit reviewed current head', async () => {
    expect(await ready({ reviews: [crReview()] })).toEqual({ code: 0, json: { ready: true, reasons: [] } })
  })
  it('not ready with no CodeRabbit review and no request', async () => {
    const r = await ready({ comments: [rate(300)] })
    expect(r.code).toBe(1)
    expect(r.json.reasons).toEqual(['no CodeRabbit review and no review request on current head'])
  })
  it('review on an older head does not count', async () => {
    const r = await ready({ reviews: [crReview('COMMENTED', 'b'.repeat(40))], comments: [req(10)] })
    expect(r.code).toBe(1)
    expect(r.json.reasons[0]).toMatch(/first request 10m ago/)
  })
  it('falls back after 3h of rate-limited requests', async () => {
    expect(await ready({ comments: [rate(300), req(181), rate(180)] })).toMatchObject({ code: 0, json: { ready: true } })
  })
  it('does not fall back at 179m', async () => {
    expect((await ready({ comments: [req(179)] })).code).toBe(1)
  })
  it('timer uses the FIRST request on this head, not the latest', async () => {
    expect((await ready({ comments: [req(200), req(30)] })).code).toBe(0)
  })
  it('requests before the head commit or force-push do not count', async () => {
    expect((await ready({ comments: [req(400)], committedAt: iso(100) })).code).toBe(1)
    expect((await ready({ comments: [req(400)], committedAt: iso(500), forcePush: iso(100) })).code).toBe(1)
  })
  it('blocks on unresolved threads, even on the timeout path', async () => {
    const r = await ready({ comments: [req(300)], threads: [{ isResolved: false }, { isResolved: true }] })
    expect(r).toMatchObject({ code: 1, json: { ready: false, reasons: ['1 unresolved review thread(s)'] } })
  })
  it('blocks on CHANGES_REQUESTED from CodeRabbit on head', async () => {
    expect((await ready({ reviews: [crReview('CHANGES_REQUESTED')] })).json.reasons).toEqual(['CodeRabbit requested changes on current head'])
  })
  it('blocks on failed and pending checks but ignores CodeRabbit and Mergify checks', async () => {
    const checks = [
      { __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'FAILURE' },
      { __typename: 'CheckRun', name: 'sdlc / gate', status: 'IN_PROGRESS', conclusion: null },
      { __typename: 'StatusContext', context: 'ci/x', state: 'SUCCESS' },
      { __typename: 'CheckRun', name: 'CodeRabbit', status: 'IN_PROGRESS', conclusion: null },
      { __typename: 'CheckRun', name: 'Mergify Merge Queue', status: 'COMPLETED', conclusion: 'FAILURE' },
    ]
    const r = await ready({ checks, reviews: [crReview()] })
    expect(r.json.reasons).toEqual(['check failed: test', 'check pending: sdlc / gate'])
  })
  it('limits to required checks when a ruleset names them', async () => {
    await writeFile(join(dir, 'rules.json'), JSON.stringify(['gate']))
    const checks = [
      { __typename: 'CheckRun', name: 'gate', status: 'COMPLETED', conclusion: 'SUCCESS' },
      { __typename: 'CheckRun', name: 'optional', status: 'COMPLETED', conclusion: 'FAILURE' },
    ]
    expect((await ready({ checks, reviews: [crReview()] })).code).toBe(0)
  })
  it('usage and API errors exit 2', async () => {
    expect(run('pr-ready.sh', ['nope']).status).toBe(2)
    expect(run('pr-ready.sh', ['o/r', '99']).status).toBe(2)
  })
})

describe.skipIf(!HAS_JQ)('coderabbit-drip.sh', () => {
  const R1 = 'o/one', R2 = 'o/two'
  const drip = (/** @type {string[]} */ extra = []) => run('coderabbit-drip.sh', ['--repo', R1, '--repo', R2, ...extra])

  it('posts on the OLDEST PR without a review on head, one only, and always exits non-zero', async () => {
    await list(R1, [1, 2]); await list(R2, [3])
    await fixture(R1, 1, pr({ number: 1, createdAt: iso(300) }))
    await fixture(R1, 2, pr({ number: 2, createdAt: iso(900) }))
    await fixture(R2, 3, pr({ number: 3, createdAt: iso(100) }))
    const r = drip()
    expect(r.status).toBe(1)
    expect(r.stdout).toContain('drip: posted o/one#2')
    expect((await posted()).trim().split('\n')).toEqual(['pr comment 2 -R o/one --body @coderabbitai review'])
  })
  it('skips reviewed-on-head and draft PRs', async () => {
    await list(R1, [1, 2]); await list(R2, [])
    await fixture(R1, 1, pr({ number: 1, createdAt: iso(900), reviews: [crReview()] }))
    await fixture(R1, 2, pr({ number: 2, createdAt: iso(800), draft: true }))
    const r = drip()
    expect(r.stdout).toContain('o/one#1 skip reviewed-current-head')
    expect(r.stdout).toContain('o/one#2 skip draft')
    expect(r.stdout).toContain('drip: none')
    expect(await posted()).toBe('')
    expect(r.status).toBe(1)
  })
  it('a review on an older head does not exclude the PR', async () => {
    await list(R1, [1]); await list(R2, [])
    await fixture(R1, 1, pr({ reviews: [crReview('COMMENTED', 'b'.repeat(40))] }))
    expect(drip().stdout).toContain('drip: posted o/one#1')
  })
  it('throttles when a request is newer than 55 minutes, posts at 56', async () => {
    await list(R1, [1]); await list(R2, [3])
    await fixture(R1, 1, pr({ number: 1, createdAt: iso(900), comments: [req(54)] }))
    await fixture(R2, 3, pr({ number: 3, createdAt: iso(100) }))
    const r = drip()
    expect(r.stdout).toContain('o/one#1 recent-request')
    expect(r.stdout).toContain('drip: throttled')
    expect(await posted()).toBe('')
    await fixture(R1, 1, pr({ number: 1, createdAt: iso(900), comments: [req(56)] }))
    expect(drip().stdout).toContain('drip: posted o/one#1')
  })
  it('--dry-run prints would-post and posts nothing', async () => {
    await list(R1, [1]); await list(R2, [])
    await fixture(R1, 1, pr())
    const r = drip(['--dry-run'])
    expect(r.stdout).toContain("drip: would-post o/one#1 '@coderabbitai review' (dry-run)")
    expect(await posted()).toBe('')
    expect(r.status).toBe(1)
  })
  it('keeps going and exits non-zero when a repo errors', async () => {
    await list(R1, [1]); await list(R2, [])
    const r = drip()
    expect(r.stdout).toContain('error reading state')
    expect(r.status).toBe(1)
  })
  it('bad usage exits 2', () => { expect(run('coderabbit-drip.sh', ['--bogus']).status).toBe(2) })
})
