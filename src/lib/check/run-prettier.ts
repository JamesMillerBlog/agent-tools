import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { presetsDir } from './presets.ts'
import type { CheckConfig, CheckResult, Output } from './types.ts'

const EXTENSIONS = '{ts,mts,cts,js,mjs,cjs,json}'
const EXCLUDES = ['!**/node_modules/**', '!**/coverage/**', '!**/pnpm-lock.yaml', '!test/fixtures/**', '!.github/**']

function patternFor(entry: string): string {
  if (/\.[a-z]+$/.test(entry)) return entry
  const base = entry === '.' ? '' : `${entry.replace(/\/$/, '')}/`
  return `${base}**/*.${EXTENSIONS}`
}

/** Run the Prettier CLI with the bundled preset. Prettier exits 1 for unformatted files, 2 for errors. */
export async function runPrettier(cwd: string, config: CheckConfig, output: Output): Promise<CheckResult> {
  const name = 'prettier'
  const bin = createRequire(import.meta.url).resolve('prettier/bin/prettier.cjs')
  const args = [
    bin,
    '--config',
    `${presetsDir}prettier.json`,
    '--no-editorconfig',
    '--no-error-on-unmatched-pattern',
    '--check',
    ...config.include.map(patternFor),
    ...EXCLUDES,
  ]
  const { code, text } = await new Promise<{ code: number | null; text: string }>(resolve => {
    const child = spawn(process.execPath, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] })
    let collected = ''
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      collected += chunk
    })
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      collected += chunk
    })
    child.on('error', () => {
      resolve({ code: null, text: collected })
    })
    child.on('close', status => {
      resolve({ code: status, text: collected })
    })
  })
  if (code === 0) return { name, status: 'pass', message: 'all files are formatted' }
  output.stderr(text)
  if (code !== 1) return { name, status: 'fail', message: 'prettier could not run' }
  const files = text
    .split('\n')
    .filter(line => line.startsWith('[warn] ') && !line.includes('Code style issues'))
    .map(line => line.slice(7))
  return {
    name,
    status: 'fail',
    message: `${String(files.length)} file(s) not formatted: ${files.slice(0, 5).join(', ')}`,
  }
}
