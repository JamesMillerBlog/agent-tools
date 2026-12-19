import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { CommandContext } from '../cli.ts'
import { failure, success } from '../lib/json.ts'

/**
 * Configuration contents are never returned: config may contain credentials.
 * Empty image.lock is expected until T6 publishes its first image.
 */
export async function run(args: string[], context: CommandContext) {
  if (args.length !== 0) return failure('status takes no arguments', 2)
  const configPath = join(
    context.env.XDG_CONFIG_HOME || join(context.env.HOME || homedir(), '.config'),
    'sdlc',
    'config.json',
  )
  const errors: string[] = []
  let configState = 'missing'
  try {
    const config: unknown = JSON.parse(await readFile(configPath, 'utf8'))
    if (config === null || Array.isArray(config) || typeof config !== 'object') {
      configState = 'malformed'
      errors.push('config must be a JSON object')
    } else {
      configState = 'configured'
    }
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
    if (code !== 'ENOENT') {
      configState = error instanceof SyntaxError ? 'malformed' : 'unreadable'
      errors.push(`config is ${configState}`)
    }
  }

  let version: unknown = null
  try {
    const pkg: { version?: unknown } = JSON.parse(
      await readFile(new URL('../../package.json', import.meta.url), 'utf8'),
    )
    version = pkg.version
  } catch {
    errors.push('cannot read installed version')
  }

  let imageDigest: string | null = null
  try {
    const lock = await readFile(new URL('../../image.lock', import.meta.url), 'utf8')
    if (lock.trim()) {
      const match = lock.match(/^digest:\s*(sha256:[a-f0-9]{64})\s*$/m)
      if (match?.[1]) imageDigest = match[1]
      else errors.push('image.lock has no valid digest')
    }
  } catch {
    errors.push('cannot read image.lock')
  }

  const data = { version, config: { path: configPath, state: configState }, image_digest: imageDigest }
  return errors.length ? failure(errors, 1, data) : success(data)
}
