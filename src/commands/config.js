// @ts-check
import { failure, success } from '../lib/json.js'
import {
  SdlcConfigError,
  configPath,
  loadSdlcConfig,
} from '../lib/sdlc-config.js'

/**
 * Format effective config with field origins (default vs file) for human output.
 * Only model/agent preference fields are ever emitted; unrelated keys in config.json
 * (such as app_id, installation_id, allowed_repos) are never printed.
 * @param {Awaited<ReturnType<typeof loadSdlcConfig>>} loaded
 */
function formatShow(loaded) {
  const { path, state, config, sources, warnings } = loaded
  const lines = [
    `path: ${path} (${state})`,
    `version: ${config.version} (${sources.version})`,
    'host:',
    `  workers.agent: ${config.host.workers.agent} (${sources['host.workers.agent']})`,
    `  workers.model: ${config.host.workers.model} (${sources['host.workers.model']})`,
    `  workers.effort: ${config.host.workers.effort} (${sources['host.workers.effort']})`,
    `  fallback (${sources['host.fallback']}):`,
    ...config.host.fallback.map(
      (entry, index) =>
        `    [${index}] ${entry.agent} ${entry.model} --effort ${entry.effort}`,
    ),
    `  unavailable: [${config.host.unavailable.join(', ')}] (${sources['host.unavailable']})`,
    'container:',
    `  workers.agent: ${config.container.workers.agent} (${sources['container.workers.agent']})`,
    `  workers.model: ${config.container.workers.model} (${sources['container.workers.model']})`,
    `  workers.effort: ${config.container.workers.effort} (${sources['container.workers.effort']})`,
  ]
  for (const warning of warnings) {
    lines.push(`warning: ${warning}`)
  }
  return `${lines.join('\n')}\n`
}

/**
 * @param {string[]} args
 * @param {import('../cli.js').CommandContext} context
 */
export async function run(args, context) {
  const subcommand = args[0]
  if (!subcommand || !['show', 'validate', 'path'].includes(subcommand)) {
    return failure('Usage: sdlc config <show|validate|path>', 2)
  }
  if (args.length !== 1) {
    return failure(`sdlc config ${subcommand} takes no additional arguments`, 2)
  }

  const path = configPath(context.env)

  if (subcommand === 'path') {
    if (!context.json) context.stdout(`${path}\n`)
    return success({ path })
  }

  let loaded
  try {
    loaded = await loadSdlcConfig({ path, env: context.env })
  } catch (error) {
    const message =
      error instanceof SdlcConfigError
        ? error.message
        : 'SDLC config validation failed'
    return failure(message, 1, subcommand === 'validate' ? { valid: false, path, state: 'invalid' } : null)
  }

  if (subcommand === 'show') {
    const data = {
      path: loaded.path,
      state: loaded.state,
      config: loaded.config,
      sources: loaded.sources,
      warnings: loaded.warnings,
    }
    if (!context.json) context.stdout(formatShow(loaded))
    return success(data)
  }

  // subcommand === 'validate'
  if (loaded.state === 'unreadable' || loaded.state === 'invalid_json') {
    return failure(loaded.warnings, 1, {
      valid: false,
      path: loaded.path,
      state: loaded.state,
      warnings: loaded.warnings,
    })
  }
  if (!context.json) {
    const summary =
      loaded.state === 'missing'
        ? `ok (missing; defaults apply): ${loaded.path}\n`
        : `ok: ${loaded.path}\n`
    context.stdout(summary)
    for (const warning of loaded.warnings) {
      context.stderr(`warning: ${warning}\n`)
    }
  }
  return success({
    valid: true,
    path: loaded.path,
    state: loaded.state,
    warnings: loaded.warnings,
  })
}
