import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { dig } from '../src/lib/json.ts'
import { filesUnder, root } from './helpers/files.ts'
import { readJson } from './helpers/json.ts'
const pkg = readJson(`${root}/package.json`)

describe('REQ-TOOLS-08 pnpm only', () => {
  it('has a pnpm lockfile and no npm lockfile', () => {
    expect(existsSync(`${root}/pnpm-lock.yaml`)).toBe(true)
    expect(existsSync(`${root}/package-lock.json`)).toBe(false)
  })

  it('pins the package manager and Node range', () => {
    expect(dig(pkg, 'packageManager')).toBe('pnpm@10.33.2')
    expect(dig(pkg, 'engines', 'node')).toBe('>=22.18 <23')
  })

  it('mentions no npm install commands in workflows, image, templates, recipes or docs', () => {
    const files = ['.github/workflows', 'image', 'templates', 'recipes', 'docs', 'README.md'].flatMap(filesUnder)
    expect(files.length).toBeGreaterThan(0)
    const offenders: string[] = []
    for (const file of files) {
      readFileSync(`${root}/${file}`, 'utf8')
        .split('\n')
        .forEach((line, index) => {
          if (!/\bnpm (ci|install|link|test)\b/.test(line)) return
          // The one allowed use: bootstrapping pnpm itself in the image.
          if (file === 'image/Dockerfile' && /npm install -g .*pnpm@/.test(line)) return
          offenders.push(`${file}:${String(index + 1)}`)
        })
    }
    expect(offenders).toEqual([])
  })
})
