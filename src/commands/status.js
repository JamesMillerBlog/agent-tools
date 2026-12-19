// @ts-check
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { failure, success } from '../lib/json.ts'

/**
 * Configuration contents are never returned: config may contain credentials.
 * Empty image.lock is expected until T6 publishes its first image.
 * @param {string[]} args
 * @param {import('../cli.js').CommandContext} context
 */
export async function run(args, context) {
  if (args.length !== 0) return failure('status takes no arguments', 2)
  const configPath = join(context.env.XDG_CONFIG_HOME || join(context.env.HOME || homedir(), '.config'), 'sdlc', 'config.json')
  const errors = []
  let configState = 'missing'
  try {
    const config = JSON.parse(await readFile(configPath, 'utf8'))
    if (config === null || Array.isArray(config) || typeof config !== 'object') {
      configState = 'malformed'
      errors.push('config must be a JSON object')
    } else {
      configState = 'configured'
    }
  } catch (error) {
    const code = /** @type {NodeJS.ErrnoException} */ (error).code
    if (code !== 'ENOENT') {
      configState = error instanceof SyntaxError ? 'malformed' : 'unreadable'
      errors.push(`config is ${configState}`)
    }
  }

  let version = null
  try {
    const pkg = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8'))
    version = pkg.version
  } catch {
    errors.push('cannot read installed version')
  }

  let imageDigest = null
  try {
    const lock = await readFile(new URL('../../image.lock', import.meta.url), 'utf8')
    if (lock.trim()) {
      const match = lock.match(/^digest:\s*(sha256:[a-f0-9]{64})\s*$/m)
      if (match) imageDigest = match[1]
      else errors.push('image.lock has no valid digest')
    }
  } catch {
    errors.push('cannot read image.lock')
  }

  const data = { version, config: { path: configPath, state: configState }, image_digest: imageDigest }
  return errors.length ? failure(errors, 1, data) : success(data)
}
