#!/usr/bin/env node
// Admin bundle helper. Reuses validateDigest and exact-line pin matcher from proofs-activation.
import { readFile, writeFile } from 'node:fs/promises'
import { realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { validateDigest } from '../proofs-activation/fill-digest.mjs'

export const bundleDirectory = dirname(fileURLToPath(import.meta.url))
const PIN_PATTERN = /^(\s*image: 'ghcr\.io\/jamesmillerblog\/agent-tools\/sdlc@|digest: )sha256:[a-f0-9]{64}('?)$/

export async function fillDigest(digest, directory = bundleDirectory) {
  validateDigest(digest)
  const path = join(directory, 'image-bump.patch')
  const before = await readFile(path, 'utf8')
  let count = 0
  const after = before.split('\n').map((line) => {
    if (!line.startsWith('+')) return line
    return `+${line.slice(1).replace(PIN_PATTERN, (_m, prefix, quote) => {
      count++
      return `${prefix}${digest}${quote}`
    })}`
  }).join('\n')
  if (count !== 4) throw new Error(`Expected exactly 4 added digest pins in image-bump.patch, found ${count}`)
  if (before !== after) await writeFile(path, after)
  return { count, changed: before !== after }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  try {
    if (process.argv.length !== 3) throw new Error('Usage: node fill-digest.mjs sha256:<64 lowercase hex>')
    const result = await fillDigest(process.argv[2])
    console.log(`image-bump.patch: ${result.changed ? `${result.count} pin(s) updated` : 'unchanged'} -> ${process.argv[2]}`)
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
