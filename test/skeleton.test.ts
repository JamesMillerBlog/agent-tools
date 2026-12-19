import { existsSync, statSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const root = fileURLToPath(new URL('../', import.meta.url))

describe('REQ-TOOLS-01 shared repository layout', () => {
  it('reserves shared tool, workflow and grant-page directories', () => {
    for (const path of [
      'bin',
      'src/commands',
      'src/lib',
      'templates/repo',
      'rules',
      'recipes/mac-docker',
      'image',
      'skills/sdlc-build',
      'grant-page',
      'docs',
      'test/fixtures',
      'test/golden',
      '.github/workflows',
    ]) {
      expect(statSync(`${root}/${path}`).isDirectory(), path).toBe(true)
    }
    expect(existsSync(`${root}/LICENSE`)).toBe(false)
  })

  it('ships an executable CLI with help available', () => {
    expect(statSync(`${root}/bin/sdlc`).mode & 0o111).not.toBe(0)
    const result = spawnSync(`${root}/bin/sdlc`, ['--help'], {
      cwd: root,
      encoding: 'utf8',
    })
    expect(result.error).toBeUndefined()
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('Usage: sdlc <command> [options]')
    expect(result.stderr).toBe('')
  })
})
