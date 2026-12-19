import { readdir, readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

/** The presets bundled with this install. `sdlc check` always runs with these. */
export const presetsDir = fileURLToPath(new URL('../../../presets/', import.meta.url))

export async function presetFiles(): Promise<string[]> {
  return (await readdir(presetsDir)).sort()
}

export function readPresetText(name: string): Promise<string> {
  return readFile(`${presetsDir}${name}`, 'utf8')
}

export async function readPresetJson(name: string): Promise<unknown> {
  return JSON.parse(await readPresetText(name))
}
