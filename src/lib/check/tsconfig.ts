import { existsSync } from 'node:fs'
import { join } from 'node:path'
import ts from 'typescript'
import { dig, entriesOf } from '../json.ts'
import { readPresetJson } from './presets.ts'
import type { CheckResult, Output } from './types.ts'

export type LoadedTsconfig = { parsed: ts.ParsedCommandLine } | { error: string }

/** Resolve <cwd>/tsconfig.json with its `extends` chain. Never searches parent directories. */
export function loadTsconfig(cwd: string): LoadedTsconfig {
  const path = join(cwd, 'tsconfig.json')
  if (!existsSync(path)) return { error: 'no tsconfig.json' }
  const read = ts.readConfigFile(path, file => ts.sys.readFile(file))
  if (read.error) return { error: ts.flattenDiagnosticMessageText(read.error.messageText, '\n') }
  return { parsed: ts.parseJsonConfigFileContent(read.config, ts.sys, cwd) }
}

/** The preset holds strictness flags only; every one must resolve to the same value in the repo. */
export async function runTsconfigLoosened(cwd: string): Promise<CheckResult> {
  const name = 'tsconfig-loosened'
  const loaded = loadTsconfig(cwd)
  if ('error' in loaded) return { name, status: 'fail', message: loaded.error }
  const preset = dig(await readPresetJson('tsconfig.json'), 'compilerOptions')
  const loosened: string[] = []
  for (const [key, expected] of entriesOf(preset)) {
    const actual: unknown = loaded.parsed.options[key]
    if (actual !== expected) loosened.push(`${key} is ${String(actual)}, the preset requires ${String(expected)}`)
  }
  if (loosened.length > 0) return { name, status: 'fail', message: loosened.join('; ') }
  return { name, status: 'pass', message: 'tsconfig keeps every preset strictness flag' }
}

export function runTsc(cwd: string, output: Output): CheckResult {
  const name = 'tsc'
  const loaded = loadTsconfig(cwd)
  if ('error' in loaded) return { name, status: 'fail', message: loaded.error }
  const program = ts.createProgram({
    rootNames: loaded.parsed.fileNames,
    options: { ...loaded.parsed.options, noEmit: true },
    ...(loaded.parsed.projectReferences ? { projectReferences: loaded.parsed.projectReferences } : {}),
  })
  const diagnostics = [...loaded.parsed.errors, ...ts.getPreEmitDiagnostics(program)]
  if (diagnostics.length === 0) return { name, status: 'pass', message: 'no type errors' }
  output.stderr(
    ts.formatDiagnostics(diagnostics, {
      getCurrentDirectory: () => cwd,
      getCanonicalFileName: file => file,
      getNewLine: () => '\n',
    }),
  )
  return { name, status: 'fail', message: `${String(diagnostics.length)} type error(s)` }
}
