#!/usr/bin/env node
// Deterministic focused DEMO checks. Output timings are not replay assertions.
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { verifyBundle } from './verify-bundle.mjs'

const check = process.argv[2]
try {
  if (check === 'bundle') {
    await verifyBundle({ dryRun: true, applyOnly: true, quiet: true })
  } else if (check === 'fill' || check === 'enrollment') {
    const pattern = check === 'fill' ? 'fills only|refuses malformed' : 'uses full verbatim'
    const directory = mkdtempSync(join(tmpdir(), 'proof-focused-'))
    try {
      const output = join(directory, 'report.json')
      const result = spawnSync('npx', ['--no-install', 'vitest', 'run', 'test/proofs-activation.test.js', '--testNamePattern', pattern, '--reporter=json', `--outputFile=${output}`], {
        encoding: 'utf8', env: { ...process.env, npm_config_offline: 'true' }, maxBuffer: 1024 * 1024,
      })
      if (result.status !== 0) throw new Error('Focused Vitest check failed; run unit suite directly for details')
      const report = JSON.parse(readFileSync(output, 'utf8'))
      if (report.numPassedTests !== (check === 'fill' ? 10 : 1)) throw new Error('Expected focused test count missing')
    } finally { rmSync(directory, { recursive: true, force: true }) }
  } else throw new Error('Usage: node patches/proofs-activation/check.mjs fill|enrollment|bundle')
  console.log(`PASS ${check}; DEMO-ONLY; not production-trusted`)
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
