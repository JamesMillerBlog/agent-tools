// JAM-358: evidence acceptance and admin-only blog caller contract.
import { describe, expect, it } from 'vitest'
import { readFileSync, existsSync, mkdtempSync, writeFileSync, chmodSync, rmSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseDocument } from 'yaml'
import { LAYERS, validateContainmentProof, verifyContainment, LOCK_URL, PROOF_URL } from '../src/lib/proof.js'

const root = resolve(import.meta.dirname, '..')
const pin = 'd7181b6378486fec1c7630c9ac7daaec1a300ae8'
const read = path => readFileSync(join(root, path), 'utf8')
// Coordinator-authorized scope: draft only after safety guard refused proof creation.
// Once landed, validate the real file, and require exact identity with reviewed draft.
const proofPath = existsSync(join(root, 'proofs/containment.json')) || process.env.SDLC_ASSERT_LANDED_CONTAINMENT === '1'
  ? 'proofs/containment.json' : 'docs/containment-proof.draft.json.txt'
function yaml(text) {
  const doc = parseDocument(text, { uniqueKeys: true })
  expect(doc.errors).toEqual([])
  return doc.toJS()
}
function callerContract(text) {
  const caller = yaml(text)
  expect(Object.keys(caller).sort()).toEqual(['jobs', 'name', 'on', 'permissions'])
  expect(caller.on).toEqual({ schedule: [{ cron: '*/15 * * * *' }], workflow_dispatch: null })
  expect(caller.permissions).toEqual({ contents: 'read', actions: 'write', 'pull-requests': 'read' })
  expect(caller.jobs).toEqual({ recheck: { uses: `JamesMillerBlog/agent-tools/.github/workflows/requires-recheck.yml@${pin}` } })
}

describe('reviewable containment draft (real file required after landing)', () => {
  it('parses and passes the verifier strict schema', () => {
    const proof = read(proofPath)
    expect(validateContainmentProof(JSON.parse(proof))).toEqual([])
    expect(proof).toBe(read('docs/containment-proof.draft.json.txt'))
  })
  it('matches image.lock exactly and cites nonempty linked evidence per layer', async () => {
    const proof = JSON.parse(read(proofPath))
    const lock = read('image.lock')
    expect(proof.image_digest).toBe(lock.match(/^digest:\s*(sha256:[a-f0-9]{64})\s*$/m)[1])
    expect(proof.test_commit).toBe('49bbe8b24479fa92c805e8e39dbc556fafbebc55')
    for (const name of LAYERS) {
      expect(proof.layers[name].evidence.trim().length).toBeGreaterThan(0)
      expect(proof.layers[name].evidence).toMatch(/https:\/\/github\.com\/JamesMillerBlog\//)
      expect(proof.layers[name].evidence.length).toBeLessThanOrEqual(2000)
    }
    // Local fixture only: the live verifier reads DEFAULT BRANCH, not this worktree.
    const result = await verifyContainment(async url => new Response(url === LOCK_URL ? lock : url === PROOF_URL ? JSON.stringify(proof) : '', { status: 200 }))
    expect(result.met).toBe(LAYERS.every(name => proof.layers[name].status === 'pass'))
    expect(result.image_digest).toBe(proof.image_digest)
  })
})

describe('blog recheck admin bundle', () => {
  it('parses one minimally privileged schedule/dispatch reusable caller pinned to reviewed main', () => {
    callerContract(read('patches/blog-recheck/requires-recheck.yml.txt'))
  })
  it('ships workflow and landed-state test together, never patch-applying consumer tests', () => {
    const patch = read('patches/blog-recheck/blog.patch')
    expect(patch).toContain('diff --git a/.github/workflows/requires-recheck.yml b/.github/workflows/requires-recheck.yml')
    expect(patch).toContain('diff --git a/scripts/release/requires-recheck.test.mjs b/scripts/release/requires-recheck.test.mjs')
    const script = read('patches/blog-recheck/requires-recheck.test.mjs.txt')
    expect(script).toContain('../../.github/workflows/requires-recheck.yml')
    expect(script).not.toMatch(/git apply|child_process|patches\//)
    expect(read('patches/blog-recheck/README.md')).toMatch(/same (?:admin )?push/i)
  })
  if (process.env.SDLC_BLOG_ROOT) {
    it('asserts actual landed blog workflow and test, not patch reconstruction', () => {
      const blog = process.env.SDLC_BLOG_ROOT
      callerContract(readFileSync(join(blog, '.github/workflows/requires-recheck.yml'), 'utf8'))
      const result = spawnSync(process.execPath, ['--test', 'scripts/release/requires-recheck.test.mjs'], { cwd: blog, encoding: 'utf8' })
      expect(result.stdout + result.stderr).toContain('fail 0')
      expect(result.status).toBe(0)
    })
  }
  it('pinned reusable matches the CP5 admin template, and only schedules failed marked PR gates', () => {
    const template = read('patches/cp5/requires-recheck.yml.txt')
    const live = read('.github/workflows/requires-recheck.yml')
    expect(live).toBe(template)
    const reusable = yaml(live)
    expect(reusable.permissions).toEqual({ contents: 'read', actions: 'write', 'pull-requests': 'read' })
    const script = reusable.jobs.recheck.steps.at(-1).run
    expect(script).toContain('node bin/sdlc proof verify containment --json')
    expect(script).toContain('select(.body | test("sdlc:requires"))')
    expect(script).toContain('--event pull_request')
    expect(script).toContain('--commit "$sha" --limit 1')
    expect(script).toContain('select(.conclusion == "failure")')
    expect(script).toContain('gh run rerun "$run_id" --repo "$REPO" --failed')
  })
  it.each([0, 1])('executes real reusable shell with stub APIs; proof exit %i', proofExit => {
    const dir = mkdtempSync(join(tmpdir(), 'recheck-contract-'))
    try {
      // API/query responses are stubbed; exact real --jq expressions are asserted above.
      // No external jq binary is required by the repository test toolchain.
      const stub = `#!/usr/bin/env node\nconst fs = require('node:fs'); const a = process.argv.slice(2);\nif (a[0] === 'pr') { const data = JSON.parse(process.env.PR_DATA); for (const p of data.filter(p => /sdlc:requires/.test(p.body))) console.log(p.number+' '+p.headRefOid); }\nelse if (a[1] === 'list') { const sha = a[a.indexOf('--commit')+1]; const data = (JSON.parse(process.env.RUN_DATA)[sha] || []).slice(0,1); for (const r of data.filter(r => r.conclusion === 'failure')) console.log(r.databaseId); }\nelse if (a[1] === 'rerun') { fs.appendFileSync(process.env.RECHECK_LOG, JSON.stringify(a)+'\\n'); } else process.exit(9);\n`
      const realNode = process.execPath
      writeFileSync(join(dir, 'gh'), stub.replace('#!/usr/bin/env node', `#!${realNode}`))
      writeFileSync(join(dir, 'node'), `#!/bin/sh\nexit ${proofExit}\n`)
      chmodSync(join(dir, 'gh'), 0o755); chmodSync(join(dir, 'node'), 0o755)
      const log = join(dir, 'reruns')
      writeFileSync(log, '')
      const prs = [
        { number: 1, body: '<!-- sdlc:requires containment-proof -->', headRefOid: 'one' },
        { number: 2, body: 'ordinary PR', headRefOid: 'two' },
        { number: 3, body: '<!-- sdlc:requires containment-proof -->', headRefOid: 'three' },
        { number: 4, body: '<!-- sdlc:requires containment-proof -->', headRefOid: 'four' },
        { number: 5, body: '<!-- sdlc:requires containment-proof -->', headRefOid: 'five' },
      ]
      const runs = { one: [{ databaseId: 11, conclusion: 'failure' }], two: [{ databaseId: 22, conclusion: 'failure' }], three: [{ databaseId: 33, conclusion: 'success' }, { databaseId: 32, conclusion: 'failure' }], four: [{ databaseId: 44, conclusion: 'cancelled' }], five: [{ databaseId: 55, conclusion: null }] }
      const script = yaml(read('.github/workflows/requires-recheck.yml')).jobs.recheck.steps.at(-1).run
      const result = spawnSync('bash', ['-c', script], { encoding: 'utf8', env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, REPO: 'example/blog', WORKFLOW_NAME: 'sdlc', PR_DATA: JSON.stringify(prs), RUN_DATA: JSON.stringify(runs), RECHECK_LOG: log } })
      expect(result.stderr).toBe('')
      expect(result.status).toBe(0)
      const lines = readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
      expect(lines).toEqual(proofExit === 0 ? [['run', 'rerun', '11', '--repo', 'example/blog', '--failed']] : [])
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
