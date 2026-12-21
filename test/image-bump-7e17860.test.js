import { describe, expect, it } from 'vitest'
import { mkdtemp, readFile, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'

const ROOT = new URL('../', import.meta.url).pathname
const BUNDLE = join(ROOT, 'patches/image-bump-7e17860')
const OLD_DIGEST = 'sha256:a3b02e689dc80495fd54b374eb7c20cafafa1fc18c33b068258ed3f60b4f31fe'
const NEW_DIGEST = 'sha256:c803f1446fc1528ef53e6339f0fcb34f88af848bd2bf70fe4620167fcf99fe20'
const PINNED_FILES = [
  'image.lock',
  '.github/workflows/gate.yml',
  '.github/workflows/grant-valid.yml',
  '.github/workflows/self-gate.yml',
]

async function isAlreadyApplied(repo) {
  const lock = (await readFile(join(repo, 'image.lock'), 'utf8')).trim()
  return lock === `digest: ${NEW_DIGEST}`
}

async function assertAppliedState(repo, patchPath) {
  for (const file of PINNED_FILES) {
    const content = await readFile(join(repo, file), 'utf8')
    expect(content).not.toContain(OLD_DIGEST)
    expect(content.split(NEW_DIGEST)).toHaveLength(2)
  }

  const oldRefs = spawnSync(
    'git',
    ['-C', repo, 'grep', '-l', OLD_DIGEST, '--', '.', ':!patches', ':!proofs', ':!test'],
    { encoding: 'utf8' },
  )
  expect(oldRefs.stdout.trim(), `unexpected old digest refs in live files:\n${oldRefs.stdout}`).toBe('')
  expect([0, 1]).toContain(oldRefs.status)

  if (patchPath) {
    const reverse = spawnSync('git', ['-C', repo, 'apply', '--reverse', '--check', patchPath], { encoding: 'utf8' })
    expect(reverse.status, reverse.stderr).toBe(0)
  }
}

describe('image-bump-7e17860 admin patch (JAM-349)', () => {
  it('applies cleanly on a scratch checkout of HEAD, replaces each pin exactly once, and changes nothing else', async () => {
    const scratch = await mkdtemp(join(tmpdir(), 'image-bump-'))
    const repo = join(scratch, 'repo')
    try {
      const clone = spawnSync('git', ['clone', '--no-hardlinks', '--shared', ROOT, repo], { encoding: 'utf8' })
      expect(clone.status, clone.stderr).toBe(0)
      const checkout = spawnSync('git', ['-C', repo, 'checkout', '--detach', 'HEAD'], { encoding: 'utf8' })
      expect(checkout.status, checkout.stderr).toBe(0)

      const patchPath = join(BUNDLE, 'image-bump.patch')
      const patchText = await readFile(patchPath, 'utf8')
      expect(patchText).toContain(`+digest: ${NEW_DIGEST}`)

      if (await isAlreadyApplied(repo)) {
        await assertAppliedState(repo, patchPath)
        return
      }

      const check = spawnSync('git', ['-C', repo, 'apply', '--check', patchPath], { encoding: 'utf8' })
      expect(check.status, check.stderr).toBe(0)
      const apply = spawnSync('git', ['-C', repo, 'apply', patchPath], { encoding: 'utf8' })
      expect(apply.status, apply.stderr).toBe(0)

      const names = spawnSync('git', ['-C', repo, 'diff', '--name-only'], { encoding: 'utf8' })
      expect(names.status).toBe(0)
      expect(names.stdout.trim().split('\n').sort()).toEqual([...PINNED_FILES].sort())

      const numstat = spawnSync('git', ['-C', repo, 'diff', '--numstat'], { encoding: 'utf8' })
      expect(numstat.status).toBe(0)
      for (const line of numstat.stdout.trim().split('\n')) {
        expect(line).toMatch(/^1\t1\t/)
      }

      await assertAppliedState(repo)
    } finally {
      await rm(scratch, { recursive: true, force: true })
    }
  })

  it.skipIf(process.env.SDLC_BUMP_SUITE_CHILD === '1')(
    'keeps the full npm test suite green after applying image-bump.patch on a scratch checkout of HEAD',
    async () => {
      const scratch = await mkdtemp(join(tmpdir(), 'image-bump-suite-'))
      const repo = join(scratch, 'repo')
      try {
        const clone = spawnSync('git', ['clone', '--no-hardlinks', '--shared', ROOT, repo], { encoding: 'utf8' })
        expect(clone.status, clone.stderr).toBe(0)
        const checkout = spawnSync('git', ['-C', repo, 'checkout', '--detach', 'HEAD'], { encoding: 'utf8' })
        expect(checkout.status, checkout.stderr).toBe(0)

        const patchPath = join(BUNDLE, 'image-bump.patch')
        if (await isAlreadyApplied(repo)) {
          await assertAppliedState(repo, patchPath)
        } else {
          const apply = spawnSync('git', ['-C', repo, 'apply', patchPath], { encoding: 'utf8' })
          expect(apply.status, apply.stderr).toBe(0)
        }

        await symlink(join(ROOT, 'node_modules'), join(repo, 'node_modules'))

        const suite = spawnSync('npm', ['test'], {
          cwd: repo,
          encoding: 'utf8',
          env: { ...process.env, SDLC_BUMP_SUITE_CHILD: '1' },
          maxBuffer: 20 * 1024 * 1024,
        })
        expect(suite.status, `${suite.stdout}\n${suite.stderr}`).toBe(0)
      } finally {
        await rm(scratch, { recursive: true, force: true })
      }
    },
    180_000,
  )

  it('waits for sshd host key before reading docker port in image/test-image.sh', async () => {
    const script = await readFile(join(ROOT, 'image/test-image.sh'), 'utf8')
    const waitIdx = script.indexOf('ssh_host_ed25519_key.pub')
    const portIdx = script.indexOf('docker port "$container" 22/tcp')
    expect(waitIdx).toBeGreaterThan(-1)
    expect(portIdx).toBeGreaterThan(waitIdx)
    expect(script).toMatch(/test -n "\$port"|\[ -n "\$port" \]/)
  })
})
