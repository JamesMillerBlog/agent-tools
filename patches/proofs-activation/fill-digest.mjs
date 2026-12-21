#!/usr/bin/env node
// Admin bundle data only. Never touches live workflow, policy, or image.lock.
import { readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

export const TOKEN = 'sha256:PROOFS_ACTIVATION_DIGEST'
export const bundleDirectory = dirname(fileURLToPath(import.meta.url))

export function validateDigest(digest) {
  if (typeof digest !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(digest) || /^sha256:([a-f0-9])\1{63}$/.test(digest)) {
    throw new Error('Digest must be sha256:<64 lowercase hex>, not a placeholder or repeated-character dummy')
  }
  return digest
}

export async function fillDigest(digest, directory = bundleDirectory) {
  validateDigest(digest)
  const files = ['gate.patch', 'gate.yml.txt', 'image.lock']
  const digestPattern = /^(\s*SDLC_PROOF_IMAGE: '|\s*(?:PROOF_IMAGE|image): 'ghcr\.io\/jamesmillerblog\/agent-tools\/sdlc@|digest: )sha256:(?:PROOFS_ACTIVATION_DIGEST|[a-f0-9]{64})('?)$/
  // Validate every input before any write. Deleted/context lines must retain main's pin.
  const updates = await Promise.all(files.map(async name => {
    const path = join(directory, name)
    const before = await readFile(path, 'utf8')
    let count = 0
    const after = before.split('\n').map(line => {
      if (name === 'gate.patch' && !line.startsWith('+')) return line
      const marker = name === 'gate.patch' ? '+' : ''
      const value = marker ? line.slice(1) : line
      return marker + value.replace(digestPattern, (_match, prefix, quote) => { count++; return `${prefix}${digest}${quote}` })
    }).join('\n')
    if (count !== ({ 'gate.patch': 11, 'gate.yml.txt': 2, 'image.lock': 1 })[name]) throw new Error(`Unexpected digest pin count in ${name}; bundle left unchanged`)
    return { name, path, before, after, count }
  }))
  for (const update of updates) {
    if (update.before !== update.after) await writeFile(update.path, update.after)
    console.log(`${update.name}: ${update.before === update.after ? 'unchanged' : `${update.count} pin(s) updated`} -> ${digest}`)
  }
  return updates.map(({ name, before, after }) => ({ name, changed: before !== after }))
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  try {
    if (process.argv.length !== 3) throw new Error('Usage: node fill-digest.mjs sha256:<64 lowercase hex>')
    await fillDigest(process.argv[2])
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
