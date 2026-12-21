#!/usr/bin/env node
// Human/admin verifier. Every protected write occurs ONLY in disposable main clone.
import { existsSync } from 'node:fs'
import { mkdtemp, cp, symlink, rm, realpath } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { fillDigest, validateDigest } from './fill-digest.mjs'

const bundle = dirname(fileURLToPath(import.meta.url))
const root = resolve(bundle, '../..')
const DUMMY = `sha256:${'123456789abcdef0'.repeat(4)}`

export async function verifyBundle({ digest, dryRun = false, base = 'main', keep = false, applyOnly = false, quiet = false } = {}) {
  if (dryRun === Boolean(digest)) throw new Error('Choose exactly one: --dry-run or --digest sha256:<64 hex>')
  const selected = validateDigest(dryRun ? DUMMY : digest)
  const capture = (command, args, cwd = root) => {
    const result = spawnSync(command, args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } })
    if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} exit=${result.status ?? 'spawn-error'}`)
    return result.stdout.trim()
  }
  const sha = capture('git', ['rev-parse', '--verify', `${base}^{commit}`])
  const directory = await mkdtemp(join(tmpdir(), 'proof-activation-'))
  const checkout = join(directory, 'main')
  const run = (command, args, cwd = checkout) => {
    const result = spawnSync(command, args, { cwd, stdio: quiet ? 'pipe' : 'inherit', env: { ...process.env, GIT_TERMINAL_PROMPT: '0', npm_config_offline: 'true', npm_config_yes: 'false' } })
    if (!quiet) console.log(`${command} ${args.join(' ')} exit=${result.status ?? 'spawn-error'}`)
    if (result.status !== 0) throw new Error(`${command} exit=${result.status ?? 'spawn-error'}`)
  }
  try {
    if (!quiet) console.log(`${dryRun ? 'DRY-RUN ONLY: dummy valid-shaped digest, NOT an image or activation proof' : 'Real supplied digest; image publication evidence remains operator-owned'}\nmain=${sha}\nimage=${selected}\nscratch=${checkout}`)
    run('git', ['clone', '--shared', '--no-checkout', '--', root, checkout], root)
    run('git', ['checkout', '--detach', sha])
    // Include this PR's inert bundle/tools and their unit tests, not unrelated working changes.
    const copied = join(checkout, 'patches/proofs-activation')
    await cp(bundle, copied, { recursive: true })
    await cp(join(root, 'test/proofs-activation.test.js'), join(checkout, 'test/proofs-activation.test.js'))
    // workflow-env.patch is the minimal first step: it must apply alone on main.
    run('git', ['apply', '--check', join(copied, 'workflow-env.patch')])
    run('git', ['apply', join(copied, 'workflow-env.patch')])
    run('git', ['apply', '--check', join(copied, 'gate.patch')])
    // Fill scratch copy only, never mutate caller's bundle or live pins.
    if (quiet) {
      // fillDigest's return remains available; silence its fixed public pin summary for deterministic DEMO check.
      const original = console.log
      try { console.log = () => {}; await fillDigest(selected, copied) } finally { console.log = original }
    } else await fillDigest(selected, copied)
    run('git', ['apply', '--check', join(copied, 'gate.patch')])
    run('git', ['apply', join(copied, 'gate.patch')])
    // REQ-PROOF-8 wiring and its same-push test updates stack on the proofs wiring, in the same push.
    run('git', ['apply', '--check', join(copied, 'layout.patch')])
    run('git', ['apply', join(copied, 'layout.patch')])
    // After PR 93 merges, patches/proofs-scope/gate.patch must also apply on top; verify when present.
    if (existsSync(join(checkout, 'patches/proofs-scope/gate.patch'))) {
      run('git', ['apply', '--check', 'patches/proofs-scope/gate.patch'])
      run('git', ['apply', 'patches/proofs-scope/gate.patch'])
    }
    if (!applyOnly) {
      await symlink(await realpath(join(root, 'node_modules')), join(checkout, 'node_modules'), 'dir')
      run('npx', ['vitest', 'run'])
    }
    if (!quiet) console.log(`PASS: bundle applied${applyOnly ? '; full suite not requested' : '; npx vitest run exit=0'}; ${dryRun ? 'DRY-RUN ONLY' : 'supplied real digest'}`)
    return { base: sha, image: selected, exitCode: 0, checkout }
  } finally {
    if (keep) { if (!quiet) console.log(`Preserved scratch: ${checkout}`) }
    else await rm(directory, { recursive: true, force: true })
  }
}

if (process.argv[1] && await realpath(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = process.argv.slice(2)
    const options = {}
    for (let i = 0; i < args.length; i++) {
      if (args[i] === '--dry-run') options.dryRun = true
      else if (args[i] === '--keep') options.keep = true
      else if (args[i] === '--apply-only') options.applyOnly = true
      else if (args[i] === '--digest' && args[i + 1]) options.digest = args[++i]
      else if (args[i] === '--base' && args[i + 1]) options.base = args[++i]
      else throw new Error('Usage: node verify-bundle.mjs (--dry-run | --digest sha256:<64 hex>) [--base main] [--keep] [--apply-only]')
    }
    await verifyBundle(options)
  } catch (error) { console.error(error.message); process.exitCode = 1 }
}
