import { describe, expect, it } from 'vitest'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { validateDigest } from '../patches/proofs-activation/fill-digest.mjs'

const ROOT = new URL('../', import.meta.url).pathname
const BUNDLE = join(ROOT, 'patches/proofs-activation')

describe('proof activation bundle v1 (retired)', () => {
  it('marks the v1 bundle README as SUPERSEDED by proofs-activation-v3', async () => {
    const readme = await readFile(join(BUNDLE, 'README.md'), 'utf8')
    expect(readme).toContain('SUPERSEDED')
    expect(readme).toContain('patches/proofs-activation-v3')
    expect(readme).toContain('PR 98')
  })

  it('retains validateDigest export for patches/image-bump-7e17860/fill-digest.mjs', () => {
    expect(() => validateDigest(`sha256:${'123456789abcdef0'.repeat(4)}`)).not.toThrow()
    expect(() => validateDigest('sha256:PROOFS_ACTIVATION_DIGEST')).toThrow(/digest/i)
  })
})
