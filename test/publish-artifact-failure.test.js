// @ts-check
// REQ-ART-2: when gh pr-artifact publish fails, its failure reason is surfaced on stderr, never file content.
import { spawnSync } from 'node:child_process'
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { canonical } from '../src/lib/proof-record.js'

const script = new URL('../bin/publish-pr-artifacts.sh', import.meta.url).pathname
const URL_OK = 'https://github.com/owner/repo/pull/7'
const HEAD = 'a'.repeat(40)
const COMMIT = 'c'.repeat(40)
const REASON = 'invalid artifact name: commas are not allowed'
const BODY_SENTINEL = 'UNIQUE_BODY_CONTENT_MUST_NOT_LEAK_9f8e7d6c'

/** @type {string} */ let root
/** @type {string} */ let proofs

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'sdlc-art-fail-'))
  proofs = join(root, 'proofs')
  await mkdir(proofs)
  await mkdir(join(root, 'bin'))
  // Stub gh prints a failure reason to stdout and exits 1.
  await writeFile(join(root, 'bin/gh'), `#!/bin/sh
if [ "$1" = pr-artifact ] && [ "$2" = publish ]; then
  printf '%s\\n' "${REASON}"
  exit 1
fi
exit 0
`)
  await chmod(join(root, 'bin/gh'), 0o755)
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

/** @param {Record<string, string>} [extra] */
function run(extra = {}) {
  return spawnSync('bash', [script, URL_OK, HEAD, proofs], {
    encoding: 'utf8',
    env: {
      PATH: `${join(root, 'bin')}:${process.env.PATH}`,
      SDLC_PROOFS_COMMIT: COMMIT,
      ...extra,
    },
  })
}

describe('REQ-ART-2 publish failure surfaces gh reason', () => {
  it('surfaces gh stdout reason on stderr for machine record publish and never leaks body content', async () => {
    const rec = {
      v: 1,
      requirement: { id: 'REQ-ART-2', text: 'Surface publish failure reason' },
      claim: `claim containing ${BODY_SENTINEL}`,
      repo: 'owner/repo',
      head: HEAD,
      image: `sha256:${'b'.repeat(64)}`,
      createdAt: 1800000000000,
      command: { argv: ['node', 'check.mjs'], cwd: '.' },
      result: {
        exitCode: 0,
        signal: null,
        stdout: 'ok\n',
        stderr: '',
        truncated: false,
        status: 'PASS',
        assertions: [{ field: 'exitCode', expected: 0, actual: 0, pass: true }],
      },
      presentation: {
        evidence: [`evidence ${BODY_SENTINEL}`],
        whyItProves: `proves ${BODY_SENTINEL}`,
        notCovered: 'other cases',
        sources: [{ path: 'src/a.js', start: 1, end: 2 }],
        media: [],
        visual: false,
        expectedFail: false,
      },
      cert: {},
      sig: 's',
    }
    await writeFile(join(proofs, 'rec-1.json'), canonical(rec))
    const result = run()
    expect(result.status).toBe(1)
    expect(result.stderr).toContain(REASON)
    expect(result.stdout + result.stderr).not.toContain(BODY_SENTINEL)
  })

  it('surfaces gh stdout reason on stderr for legacy combined publish and never leaks body content', async () => {
    await writeFile(join(proofs, 'proof.md'), `body ${BODY_SENTINEL}\n`)
    const result = run()
    expect(result.status).toBe(1)
    expect(result.stderr).toContain(REASON)
    expect(result.stdout + result.stderr).not.toContain(BODY_SENTINEL)
  })

  it('exits 1 (not 141/SIGPIPE) and truncates when gh emits >128 KiB of diagnostic output', async () => {
    await writeFile(join(root, 'bin/gh'), `#!/bin/sh
if [ "$1" = pr-artifact ] && [ "$2" = publish ]; then
  printf 'PREFIX_REASON '
  node -e 'process.stdout.write("x".repeat(131072))'
  printf '\\n'
  exit 1
fi
exit 0
`)
    await chmod(join(root, 'bin/gh'), 0o755)
    await writeFile(join(proofs, 'proof.md'), `body ${BODY_SENTINEL}\n`)
    const result = run()
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('PREFIX_REASON')
    expect(result.stderr.endsWith('\n')).toBe(true)
    expect(result.stdout + result.stderr).not.toContain(BODY_SENTINEL)
    expect(Buffer.byteLength(result.stderr)).toBeLessThan(8192)
  })
})
