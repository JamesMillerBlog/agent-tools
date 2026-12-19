// @ts-check
// Installs the pinned gitleaks release into a directory (default /usr/local/bin).
// Pinned version and sha256 per architecture; any mismatch aborts the build/job.
// Usage: node install-gitleaks.mjs [dest-dir]
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const VERSION = '8.30.1'
const SHA256 = /** @type {Record<string, {file: string, sha256: string}>} */ ({
  x64: { file: `gitleaks_${VERSION}_linux_x64.tar.gz`, sha256: '551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb' },
  arm64: { file: `gitleaks_${VERSION}_linux_arm64.tar.gz`, sha256: 'e4a487ee7ccd7d3a7f7ec08657610aa3606637dab924210b3aee62570fb4b080' },
})

const target = SHA256[process.arch]
if (!target) throw new Error(`unsupported architecture ${process.arch}`)
const dest = process.argv[2] ?? '/usr/local/bin'
const url = `https://github.com/gitleaks/gitleaks/releases/download/v${VERSION}/${target.file}`
const response = await fetch(url, { redirect: 'follow' })
if (!response.ok) throw new Error(`download failed: ${response.status}`)
const data = Buffer.from(await response.arrayBuffer())
if (createHash('sha256').update(data).digest('hex') !== target.sha256) throw new Error('gitleaks checksum mismatch; refusing to install')
const work = mkdtempSync(join(tmpdir(), 'gitleaks-'))
try {
  writeFileSync(join(work, target.file), data)
  execFileSync('tar', ['-xzf', join(work, target.file), '-C', work, 'gitleaks'])
  mkdirSync(dest, { recursive: true })
  copyFileSync(join(work, 'gitleaks'), join(dest, 'gitleaks'))
  chmodSync(join(dest, 'gitleaks'), 0o755)
} finally { rmSync(work, { recursive: true, force: true }) }
console.log(`installed gitleaks ${VERSION} (${process.arch}) to ${dest}`)
