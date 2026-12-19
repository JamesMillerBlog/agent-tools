// @ts-check
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const root = fileURLToPath(new URL('../', import.meta.url))
const pkg = JSON.parse(readFileSync(`${root}/package.json`, 'utf8'))

/** @param {string} path @returns {string[]} */
function filesUnder(path) {
  const full = `${root}/${path}`
  if (!existsSync(full)) return []
  if (statSync(full).isFile()) return [path]
  return readdirSync(full, { withFileTypes: true }).flatMap(entry =>
    entry.isDirectory() ? filesUnder(`${path}/${entry.name}`) : [`${path}/${entry.name}`],
  )
}

describe('REQ-TOOLS-08 pnpm only', () => {
  it('has a pnpm lockfile and no npm lockfile', () => {
    expect(existsSync(`${root}/pnpm-lock.yaml`)).toBe(true)
    expect(existsSync(`${root}/package-lock.json`)).toBe(false)
  })

  it('pins the package manager and Node range', () => {
    expect(pkg.packageManager).toBe('pnpm@10.33.2')
    expect(pkg.engines.node).toBe('>=22.18 <23')
  })

  it('mentions no npm install commands in workflows, image, templates, recipes or docs', () => {
    const files = ['.github/workflows', 'image', 'templates', 'recipes', 'docs', 'README.md'].flatMap(filesUnder)
    expect(files.length).toBeGreaterThan(0)
    const offenders = []
    for (const file of files) {
      readFileSync(`${root}/${file}`, 'utf8')
        .split('\n')
        .forEach((line, index) => {
          if (!/\bnpm (ci|install|link|test)\b/.test(line)) return
          // The one allowed use: bootstrapping pnpm itself in the image.
          if (file === 'image/Dockerfile' && /npm install -g .*pnpm@/.test(line)) return
          offenders.push(`${file}:${index + 1}`)
        })
    }
    expect(offenders).toEqual([])
  })
})
