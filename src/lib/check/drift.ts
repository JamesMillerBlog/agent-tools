import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { dig } from '../json.ts'
import { presetFiles, readPresetText } from './presets.ts'
import type { CheckResult } from './types.ts'

const SOURCE_PACKAGE = '@jamesmillerblog/agent-tools'

/** Installed presets under .sdlc/presets must be byte-identical to the bundled ones. */
export async function runPresetsDrift(cwd: string): Promise<CheckResult> {
  const name = 'presets-drift'
  try {
    const pkg: unknown = JSON.parse(await readFile(join(cwd, 'package.json'), 'utf8'))
    if (dig(pkg, 'name') === SOURCE_PACKAGE)
      return { name, status: 'skip', message: 'agent-tools holds the source presets' }
  } catch {
    // No readable package.json: fall through and compare the installed presets.
  }
  const problems: string[] = []
  for (const file of await presetFiles()) {
    let installed: string
    try {
      installed = await readFile(join(cwd, '.sdlc/presets', file), 'utf8')
    } catch {
      problems.push(`missing ${file}`)
      continue
    }
    if (installed !== (await readPresetText(file))) problems.push(`drift ${file}`)
  }
  if (problems.length > 0) return { name, status: 'fail', message: problems.join('; ') }
  return { name, status: 'pass', message: 'installed presets match the bundled presets' }
}
