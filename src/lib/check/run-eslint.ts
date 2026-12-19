import { ESLint } from 'eslint'
import { buildEslintConfig } from './eslint-config.ts'
import type { CheckConfig, CheckResult, Output } from './types.ts'

export async function runEslint(cwd: string, config: CheckConfig, output: Output): Promise<CheckResult> {
  const name = 'eslint'
  const eslint = new ESLint({
    cwd,
    overrideConfigFile: true,
    overrideConfig: await buildEslintConfig(cwd, config.eslintRules),
    errorOnUnmatchedPattern: false,
  })
  const results = await eslint.lintFiles(config.include)
  const failing = results.filter(result => result.messages.length > 0)
  if (failing.length === 0) return { name, status: 'pass', message: 'no lint problems' }
  output.stderr(await (await eslint.loadFormatter('stylish')).format(results))
  const problems = failing.reduce((total, result) => total + result.messages.length, 0)
  const rules = new Set<string>()
  for (const result of failing) for (const message of result.messages) rules.add(message.ruleId ?? 'parse-error')
  return {
    name,
    status: 'fail',
    message: `${String(problems)} problem(s) in ${String(failing.length)} file(s): ${[...rules].slice(0, 8).join(', ')}`,
  }
}
