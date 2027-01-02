// @ts-check
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const ALLOWED_AGENTS = Object.freeze(['antigravity', 'pi', 'claude'])
export const ALLOWED_EFFORTS = Object.freeze([
  'none',
  'minimal',
  'low',
  'medium',
])

export const FORBIDDEN_EFFORTS = Object.freeze(['high', 'xhigh', 'max'])

export const ALLOWED_ROLES = Object.freeze([
  'planner',
  'builder',
  'reviewer',
  'watcher',
  'fix-planner',
  'fix-builder',
])

export const CORE_ROLES = Object.freeze(['planner', 'builder', 'reviewer'])

export const ROLE_HARNESS_COMPAT = Object.freeze({
  pi: Object.freeze({
    defaultModel: 'opencode/glm-5.3',
    defaultEffort: 'medium',
    models: Object.freeze(['opencode/glm-5.3']),
    requiredEffort: null,
  }),
  antigravity: Object.freeze({
    defaultModel: 'gemini-helium',
    defaultEffort: 'medium',
    models: Object.freeze(['gemini-neon', 'gemini-helium']),
    requiredEffort: 'medium',
  }),
})

export const DEFAULT_ROLE_CONFIG = Object.freeze({
  planner: Object.freeze({
    harness: 'antigravity',
    model: 'gemini-neon',
    effort: 'medium',
  }),
  builder: Object.freeze({
    harness: 'antigravity',
    model: 'gemini-helium',
    effort: 'medium',
  }),
  reviewer: Object.freeze({
    harness: 'pi',
    model: 'opencode/glm-5.3',
    effort: 'medium',
  }),
})

const HIGH_EFFORT_MODEL_VARIANT_RE = /(?:^|[\s(_/:.-])(x?high|max)(?:$|[\s)_/:.-])/i

export const HOST_MODEL_ALLOWLIST = Object.freeze({
  antigravity: /^gemini-[a-z0-9._-]+$/,
  pi: /^openai-codex\/[a-z0-9._-]+$/,
  claude: /^claude-sonnet-5-5$/,
})

export const CONTAINER_MODEL_ALLOWLIST = Object.freeze({
  pi: /^opencode\/[a-z0-9._-]+$/,
})

/** @type {Readonly<{
 *   version: 1,
 *   host: Readonly<{
 *     workers: Readonly<{ agent: 'antigravity', model: 'gemini-helium', effort: 'medium' }>,
 *     fallback: ReadonlyArray<Readonly<{ agent: string, model: string, effort: string }>>,
 *     unavailable: ReadonlyArray<string>,
 *   }>,
 *   container: Readonly<{
 *     workers: Readonly<{ agent: 'pi', model: 'opencode/glm-5.3', effort: 'medium' }>,
 *   }>,
 * }>} */
export const DEFAULT_SDLC_CONFIG = Object.freeze({
  version: 1,
  host: Object.freeze({
    workers: Object.freeze({
      agent: 'antigravity',
      model: 'gemini-helium',
      effort: 'medium',
    }),
    fallback: Object.freeze([
      Object.freeze({
        agent: 'pi',
        model: 'openai-codex/gpt-6.1-sol',
        effort: 'medium',
      }),
      Object.freeze({
        agent: 'claude',
        model: 'claude-sonnet-5-5',
        effort: 'medium',
      }),
    ]),
    unavailable: Object.freeze([]),
  }),
  container: Object.freeze({
    workers: Object.freeze({
      agent: 'pi',
      model: 'opencode/glm-5.3',
      effort: 'medium',
    }),
  }),
})

export const DEPRECATED_HOST_MODEL_PLACEMENTS = Object.freeze({
  codex: Object.freeze({
    agent: 'pi',
    model: 'openai-codex/gpt-6.1-sol',
    effort: 'medium',
  }),
  sonnet: Object.freeze({
    agent: 'claude',
    model: 'claude-sonnet-5-5',
    effort: 'medium',
  }),
})

export class SdlcConfigError extends Error {
  /** @param {string} message @param {string} [field] */
  constructor(message, field) {
    super(message)
    this.name = 'SdlcConfigError'
    this.field = field
  }
}

/**
 * Enforce the repository-wide medium effort cap.
 * @param {unknown} effort
 * @param {string} [field='effort']
 */
export function assertAllowedEffort(effort, field = 'effort') {
  if (typeof effort !== 'string' || !ALLOWED_EFFORTS.includes(effort)) {
    throw new SdlcConfigError(
      `Invalid config field ${field}: effort "${String(effort)}" is not allowed (allowed: ${ALLOWED_EFFORTS.join(', ')}; hard cap is medium)`,
      field,
    )
  }
}

/**
 * Reject model names that encode a high, xhigh, or max effort variant.
 * @param {unknown} model
 * @param {string} [field='model']
 */
export function assertNoHighEffortModelVariant(model, field = 'model') {
  if (typeof model === 'string' && HIGH_EFFORT_MODEL_VARIANT_RE.test(model)) {
    throw new SdlcConfigError(
      `Invalid config field ${field}: high-effort model variant "${model}" is not allowed (hard cap is medium)`,
      field,
    )
  }
}

/** @param {unknown} value */
function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** @returns {typeof DEFAULT_SDLC_CONFIG extends infer _ ? {
 *   version: 1,
 *   host: {
 *     workers: { agent: string, model: string, effort: string },
 *     fallback: Array<{ agent: string, model: string, effort: string }>,
 *     unavailable: string[],
 *   },
 *   container: {
 *     workers: { agent: string, model: string, effort: string },
 *   },
 * } : never} */
export function cloneDefaultConfig() {
  return {
    version: 1,
    host: {
      workers: { ...DEFAULT_SDLC_CONFIG.host.workers },
      fallback: DEFAULT_SDLC_CONFIG.host.fallback.map((entry) => ({ ...entry })),
      unavailable: [...DEFAULT_SDLC_CONFIG.host.unavailable],
    },
    container: {
      workers: { ...DEFAULT_SDLC_CONFIG.container.workers },
    },
  }
}

/** @param {'default' | 'file'} source */
function defaultSources(source) {
  return {
    version: source,
    'host.workers.agent': source,
    'host.workers.model': source,
    'host.workers.effort': source,
    'host.fallback': source,
    'host.unavailable': source,
    'container.workers.agent': source,
    'container.workers.model': source,
    'container.workers.effort': source,
  }
}

/**
 * Resolve the single local SDLC config path.
 * Priority: SDLC_CONFIG > XDG_CONFIG_HOME/sdlc/config.json > HOME/.config/sdlc/config.json
 * @param {NodeJS.ProcessEnv} [env]
 */
export function configPath(env = process.env) {
  if (env.SDLC_CONFIG) return env.SDLC_CONFIG
  const base =
    env.XDG_CONFIG_HOME || join(env.HOME || homedir(), '.config')
  return join(base, 'sdlc', 'config.json')
}

/**
 * Reject unknown keys in a config section.
 * @param {Record<string, unknown>} obj
 * @param {string[]} allowedKeys
 * @param {string} prefix
 */
function assertAllowedKeys(obj, allowedKeys, prefix) {
  for (const key of Object.keys(obj)) {
    if (!allowedKeys.includes(key)) {
      const field = prefix ? `${prefix}.${key}` : key
      if (/hold/i.test(key)) {
        throw new SdlcConfigError(
          `Invalid config field ${field}: GLM hold flag cannot be configured or cleared`,
          field,
        )
      }
      if (/purpose|override/i.test(key)) {
        throw new SdlcConfigError(
          `Invalid config field ${field}: per-purpose overrides are not allowed`,
          field,
        )
      }
      throw new SdlcConfigError(
        `Invalid config field ${field}: unknown field (allowed: ${allowedKeys.join(', ')})`,
        field,
      )
    }
  }
}

/**
 * Validate a single { agent, model, effort } placement entry.
 * @param {unknown} raw
 * @param {'host' | 'container'} placement
 * @param {string} fieldPrefix
 */
function validatePlacementEntry(raw, placement, fieldPrefix) {
  if (!isPlainObject(raw)) {
    throw new SdlcConfigError(
      `Invalid config field ${fieldPrefix}: expected an object with agent, model, effort`,
      fieldPrefix,
    )
  }
  const obj = /** @type {Record<string, unknown>} */ (raw)
  assertAllowedKeys(obj, ['agent', 'model', 'effort'], fieldPrefix)

  const agentField = `${fieldPrefix}.agent`
  const modelField = `${fieldPrefix}.model`
  const effortField = `${fieldPrefix}.effort`

  if (typeof obj.agent !== 'string' || !ALLOWED_AGENTS.includes(obj.agent)) {
    throw new SdlcConfigError(
      `Invalid config field ${agentField}: must be one of ${ALLOWED_AGENTS.join(', ')}`,
      agentField,
    )
  }
  if (typeof obj.model !== 'string' || !obj.model.trim()) {
    throw new SdlcConfigError(
      `Invalid config field ${modelField}: must be a non-empty string`,
      modelField,
    )
  }
  assertNoHighEffortModelVariant(obj.model, modelField)
  assertAllowedEffort(obj.effort, effortField)

  // Hard rule: opencode-go is never allowed anywhere.
  if (/^opencode-go(\/|$)/i.test(obj.model)) {
    throw new SdlcConfigError(
      `Invalid config field ${modelField}: opencode-go models are forbidden`,
      modelField,
    )
  }

  if (placement === 'host') {
    // Hard rule: GLM / opencode models are container-only.
    if (/glm/i.test(obj.model) || /^opencode\//i.test(obj.model)) {
      throw new SdlcConfigError(
        `Invalid config field ${modelField}: GLM and opencode models are container-only`,
        modelField,
      )
    }
    const allow = HOST_MODEL_ALLOWLIST[obj.agent]
    if (!allow || !allow.test(obj.model)) {
      throw new SdlcConfigError(
        `Invalid config field ${modelField}: model "${obj.model}" is not allowlisted for host agent "${obj.agent}"`,
        modelField,
      )
    }
    // Hard rule: Claude is only allowed at claude-sonnet-5-5 medium unless extended by repo PR.
    if (obj.agent === 'claude' && obj.effort !== 'medium') {
      throw new SdlcConfigError(
        `Invalid config field ${effortField}: claude is restricted to effort "medium"`,
        effortField,
      )
    }
  } else {
    if (obj.agent !== 'pi') {
      throw new SdlcConfigError(
        `Invalid config field ${agentField}: container workers must use agent "pi"`,
        agentField,
      )
    }
    const allow = CONTAINER_MODEL_ALLOWLIST[obj.agent]
    if (!allow || !allow.test(obj.model)) {
      throw new SdlcConfigError(
        `Invalid config field ${modelField}: model "${obj.model}" is not allowlisted for container agent "${obj.agent}"`,
        modelField,
      )
    }
  }

  return { agent: obj.agent, model: obj.model, effort: obj.effort }
}

/**
 * Validate and normalize raw JSON config data against schema and hard rules.
 * Unknown top-level keys (such as token.js's app_id, installation_id, allowed_repos)
 * are preserved on disk and ignored here so both features share one config.json cleanly.
 * @param {unknown} raw
 */
export function validateSdlcConfig(raw) {
  if (!isPlainObject(raw)) {
    throw new SdlcConfigError('Invalid config: root value must be a JSON object', 'root')
  }
  const obj = /** @type {Record<string, unknown>} */ (raw)

  for (const key of Object.keys(obj)) {
    if (/hold/i.test(key)) {
      throw new SdlcConfigError(
        `Invalid config field ${key}: GLM hold flag cannot be configured or cleared`,
        key,
      )
    }
    if (/purpose|override/i.test(key)) {
      throw new SdlcConfigError(
        `Invalid config field ${key}: per-purpose overrides are not allowed`,
        key,
      )
    }
  }

  const config = cloneDefaultConfig()
  const sources = defaultSources('default')

  if ('version' in obj) {
    if (obj.version !== 1) {
      throw new SdlcConfigError(
        'Invalid config field version: must be integer 1',
        'version',
      )
    }
    config.version = 1
    sources.version = 'file'
  }

  if ('host' in obj) {
    if (!isPlainObject(obj.host)) {
      throw new SdlcConfigError(
        'Invalid config field host: expected an object',
        'host',
      )
    }
    const host = /** @type {Record<string, unknown>} */ (obj.host)
    assertAllowedKeys(host, ['workers', 'fallback', 'unavailable'], 'host')

    if ('workers' in host) {
      config.host.workers = validatePlacementEntry(
        host.workers,
        'host',
        'host.workers',
      )
      sources['host.workers.agent'] = 'file'
      sources['host.workers.model'] = 'file'
      sources['host.workers.effort'] = 'file'
    }

    if ('fallback' in host) {
      if (!Array.isArray(host.fallback)) {
        throw new SdlcConfigError(
          'Invalid config field host.fallback: expected an array',
          'host.fallback',
        )
      }
      config.host.fallback = host.fallback.map((entry, index) =>
        validatePlacementEntry(entry, 'host', `host.fallback[${index}]`),
      )
      sources['host.fallback'] = 'file'
    }

    if ('unavailable' in host) {
      if (!Array.isArray(host.unavailable)) {
        throw new SdlcConfigError(
          'Invalid config field host.unavailable: expected an array of agent ids',
          'host.unavailable',
        )
      }
      const seen = new Set()
      for (let i = 0; i < host.unavailable.length; i += 1) {
        const id = host.unavailable[i]
        if (typeof id !== 'string' || !ALLOWED_AGENTS.includes(id)) {
          throw new SdlcConfigError(
            `Invalid config field host.unavailable[${i}]: must be one of ${ALLOWED_AGENTS.join(', ')}`,
            `host.unavailable[${i}]`,
          )
        }
        seen.add(id)
      }
      config.host.unavailable = [...seen]
      sources['host.unavailable'] = 'file'
    }
  }

  if ('container' in obj) {
    if (!isPlainObject(obj.container)) {
      throw new SdlcConfigError(
        'Invalid config field container: expected an object',
        'container',
      )
    }
    const container = /** @type {Record<string, unknown>} */ (obj.container)
    assertAllowedKeys(container, ['workers'], 'container')

    if ('workers' in container) {
      config.container.workers = validatePlacementEntry(
        container.workers,
        'container',
        'container.workers',
      )
      sources['container.workers.agent'] = 'file'
      sources['container.workers.model'] = 'file'
      sources['container.workers.effort'] = 'file'
    }
  }

  if ('roles' in obj) {
    if (!isPlainObject(obj.roles)) {
      throw new SdlcConfigError(
        'Invalid config field roles: expected an object',
        'roles',
      )
    }
    const roles = /** @type {Record<string, unknown>} */ (obj.roles)
    assertAllowedKeys(roles, [...ALLOWED_ROLES], 'roles')
    /** @type {Record<string, { harness?: string, model?: string, effort?: string }>} */
    const normalizedRoles = {}
    for (const [role, entry] of Object.entries(roles)) {
      const rolePrefix = `roles.${role}`
      if (!isPlainObject(entry)) {
        throw new SdlcConfigError(
          `Invalid config field ${rolePrefix}: expected an object`,
          rolePrefix,
        )
      }
      const roleObj = /** @type {Record<string, unknown>} */ (entry)
      assertAllowedKeys(roleObj, ['harness', 'agent', 'model', 'effort'], rolePrefix)
      if ('agent' in roleObj) {
        if (
          typeof roleObj.agent !== 'string' ||
          !ALLOWED_AGENTS.includes(roleObj.agent)
        ) {
          throw new SdlcConfigError(
            `Invalid config field ${rolePrefix}.agent: must be one of ${ALLOWED_AGENTS.join(', ')}`,
            `${rolePrefix}.agent`,
          )
        }
      }
      if ('harness' in roleObj) {
        if (
          typeof roleObj.harness !== 'string' ||
          !ALLOWED_AGENTS.includes(roleObj.harness)
        ) {
          throw new SdlcConfigError(
            `Invalid config field ${rolePrefix}.harness: must be one of ${ALLOWED_AGENTS.join(', ')}`,
            `${rolePrefix}.harness`,
          )
        }
      }
      if ('model' in roleObj) {
        if (typeof roleObj.model !== 'string' || !roleObj.model.trim()) {
          throw new SdlcConfigError(
            `Invalid config field ${rolePrefix}.model: must be a non-empty string`,
            `${rolePrefix}.model`,
          )
        }
        assertNoHighEffortModelVariant(roleObj.model, `${rolePrefix}.model`)
        if (/^opencode-go(\/|$)/i.test(roleObj.model)) {
          throw new SdlcConfigError(
            `Invalid config field ${rolePrefix}.model: opencode-go models are forbidden`,
            `${rolePrefix}.model`,
          )
        }
      }
      if ('effort' in roleObj) {
        assertAllowedEffort(roleObj.effort, `${rolePrefix}.effort`)
        if (
          (roleObj.agent === 'claude' || roleObj.harness === 'claude') &&
          roleObj.effort !== 'medium'
        ) {
          throw new SdlcConfigError(
            `Invalid config field ${rolePrefix}.effort: claude is restricted to effort "medium"`,
            `${rolePrefix}.effort`,
          )
        }
      }
      normalizedRoles[role] = /** @type {{ harness?: string, model?: string, effort?: string }} */ ({
        ...roleObj,
      });
    }
    /** @type {any} */ (config).roles = normalizedRoles;
    /** @type {any} */ (sources).roles = 'file';
  }

  return { config, sources }
}

/**
 * Load the single local SDLC config file.
 * - Missing, unreadable, or invalid JSON => defaults plus a clear warning.
 * - Invalid VALUES => throws SdlcConfigError naming the field.
 * @param {{ env?: NodeJS.ProcessEnv, path?: string }} [options]
 */
export async function loadSdlcConfig(options = {}) {
  const path = options.path ?? configPath(options.env)
  /** @type {string[]} */
  const warnings = []
  let text
  try {
    text = await readFile(path, 'utf8')
  } catch (error) {
    const code = /** @type {NodeJS.ErrnoException} */ (error).code
    if (code === 'ENOENT') {
      warnings.push(
        `SDLC config file missing at ${path}; using safe defaults`,
      )
      return {
        path,
        exists: false,
        state: /** @type {'missing'} */ ('missing'),
        config: cloneDefaultConfig(),
        sources: defaultSources('default'),
        warnings,
      }
    }
    warnings.push(
      `SDLC config file unreadable at ${path}; using safe defaults`,
    )
    return {
      path,
      exists: true,
      state: /** @type {'unreadable'} */ ('unreadable'),
      config: cloneDefaultConfig(),
      sources: defaultSources('default'),
      warnings,
    }
  }

  let raw
  try {
    raw = JSON.parse(text)
    if (!isPlainObject(raw)) {
      throw new SyntaxError('config root must be a JSON object')
    }
  } catch {
    warnings.push(
      `SDLC config file contains invalid JSON object at ${path}; using safe defaults`,
    )
    return {
      path,
      exists: true,
      state: /** @type {'invalid_json'} */ ('invalid_json'),
      config: cloneDefaultConfig(),
      sources: defaultSources('default'),
      warnings,
    }
  }

  const { config, sources } = validateSdlcConfig(raw)
  return {
    path,
    exists: true,
    state: /** @type {'file'} */ ('file'),
    config,
    sources,
    warnings,
  }
}

/**
 * Pick the effective host worker placement from config, respecting host.unavailable
 * and the ordered host.fallback list.
 * @param {ReturnType<typeof cloneDefaultConfig>} config
 */
export function resolveHostPlacement(config) {
  const unavailable = new Set(config.host.unavailable)
  if (!unavailable.has(config.host.workers.agent)) {
    return { ...config.host.workers, source: 'primary' }
  }
  for (let i = 0; i < config.host.fallback.length; i += 1) {
    const candidate = config.host.fallback[i]
    if (!unavailable.has(candidate.agent)) {
      return { ...candidate, source: `fallback[${i}]` }
    }
  }
  throw new SdlcConfigError(
    `All configured host agents are marked down in host.unavailable: ${[...unavailable].join(', ')}`,
    'host.unavailable',
  )
}

/**
 * Resolve effective { role, harness, model, effort, source } for a core role
 * (planner, builder, reviewer), merging config.roles[role] over DEFAULT_ROLE_CONFIG
 * and enforcing the repository-wide medium effort cap and agent/model rules.
 * @param {any} config
 * @param {string} role
 */
export function resolveRoleConfig(config, role) {
  if (typeof role !== 'string' || !CORE_ROLES.includes(role)) {
    throw new SdlcConfigError(
      `Invalid role "${String(role)}" (expected one of: ${CORE_ROLES.join(', ')})`,
      'role',
    )
  }
  const defaults =
    DEFAULT_ROLE_CONFIG[/** @type {'planner' | 'builder' | 'reviewer'} */ (role)]
  const rawOverride = config?.roles?.[role]
  const hasOverride = isPlainObject(rawOverride)
  const override = hasOverride
    ? /** @type {Record<string, unknown>} */ (rawOverride)
    : {}

  const hasHarnessOverride =
    override.harness !== undefined || override.agent !== undefined
  const harness =
    override.harness !== undefined
      ? override.harness
      : override.agent !== undefined
        ? override.agent
        : defaults.harness

  if (typeof harness !== 'string' || !ALLOWED_AGENTS.includes(harness)) {
    throw new SdlcConfigError(
      `Invalid config field roles.${role}.harness: must be one of ${ALLOWED_AGENTS.join(', ')}`,
      `roles.${role}.harness`,
    )
  }
  if (harness === 'claude') {
    throw new SdlcConfigError(
      `Invalid config field roles.${role}.harness: harness "claude" is unsupported until JAM-432 provisions Claude CLI and sdlc-claude-credential`,
      `roles.${role}.harness`,
    )
  }
  const compat =
    ROLE_HARNESS_COMPAT[/** @type {'pi' | 'antigravity'} */ (harness)]
  const model =
    override.model !== undefined
      ? override.model
      : hasHarnessOverride && harness !== defaults.harness
        ? compat.defaultModel
        : defaults.model
  const effort = override.effort !== undefined ? override.effort : defaults.effort

  if (typeof model !== 'string' || !model.trim()) {
    throw new SdlcConfigError(
      `Invalid config field roles.${role}.model: must be a non-empty string`,
      `roles.${role}.model`,
    )
  }
  assertNoHighEffortModelVariant(model, `roles.${role}.model`)
  if (/^opencode-go(\/|$)/i.test(model)) {
    throw new SdlcConfigError(
      `Invalid config field roles.${role}.model: opencode-go models are forbidden`,
      `roles.${role}.model`,
    )
  }
  if (!compat.models.includes(model)) {
    throw new SdlcConfigError(
      `Invalid config field roles.${role}.model: model "${model}" is not supported for harness "${harness}" (expected one of: ${compat.models.join(', ')})`,
      `roles.${role}.model`,
    )
  }
  assertAllowedEffort(effort, `roles.${role}.effort`)
  if (compat.requiredEffort && effort !== compat.requiredEffort) {
    throw new SdlcConfigError(
      `Invalid config field roles.${role}.effort: harness "${harness}" only supports effort "${compat.requiredEffort}" (received "${effort}")`,
      `roles.${role}.effort`,
    )
  }

  return {
    role,
    harness,
    model,
    effort,
    source: /** @type {'default' | 'file'} */ (hasOverride ? 'file' : 'default'),
  }
}
