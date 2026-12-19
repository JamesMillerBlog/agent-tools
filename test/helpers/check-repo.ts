import { cp, mkdtemp, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { root } from './files.ts'

/**
 * Copy a fixture to a fresh temp directory so TypeScript and ESLint cannot walk up into this
 * repository's own node_modules, and install the bundled presets like `setup-repo` will.
 */
export async function copyFixture(name: string, options: { presets?: boolean } = {}): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), `sdlc-check-${name}-`))
  await cp(join(root, 'test/fixtures/check', name), directory, { recursive: true })
  if (options.presets ?? true) await cp(join(root, 'presets'), join(directory, '.sdlc/presets'), { recursive: true })
  return directory
}

export async function presetNames(): Promise<string[]> {
  return (await readdir(join(root, 'presets'))).sort()
}
