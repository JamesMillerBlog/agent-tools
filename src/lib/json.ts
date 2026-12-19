/**
 * Handlers export run(args, context) and return this result. Errors are public,
 * safe-to-print strings. Do not include credentials or raw upstream responses.
 * Exit codes: 0 success, 1 failed check, 2 usage, 3 pending timeout (pr shepherd).
 * Handlers may throw; the router replaces unexpected exceptions with a generic
 * failure. Handlers must not write stdout in JSON mode; the router owns it.
 */
export type CommandResult = { data: unknown; errors: string[]; exitCode: 0 | 1 | 2 | 3 }

export function success(data: unknown = null): CommandResult {
  return { data, errors: [], exitCode: 0 }
}

export function failure(errors: string | string[], exitCode: 1 | 2 | 3 = 1, data: unknown = null): CommandResult {
  return { data, errors: Array.isArray(errors) ? errors : [errors], exitCode }
}

export function isCommandResult(value: unknown): value is CommandResult {
  if (!value || typeof value !== 'object') return false
  if (!('data' in value && 'exitCode' in value && 'errors' in value)) return false
  const { data, exitCode, errors } = value
  return (
    Object.hasOwn(value, 'data') &&
    data !== undefined &&
    (exitCode === 0 || exitCode === 1 || exitCode === 2 || exitCode === 3) &&
    Array.isArray(errors) &&
    errors.every(error => typeof error === 'string') &&
    (exitCode === 0 ? errors.length === 0 : errors.length > 0)
  )
}

/** Walk plain-object keys; anything that is not an object ends the walk with undefined. */
export function dig(value: unknown, ...keys: string[]): unknown {
  let current = value
  for (const key of keys) {
    if (!current || typeof current !== 'object') return undefined
    current = Reflect.get(current, key)
  }
  return current
}

/** The value itself when it is an array, otherwise an empty array. */
export function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

/** Own enumerable entries of an object value; anything else has none. */
export function entriesOf(value: unknown): [string, unknown][] {
  return value && typeof value === 'object' ? Object.entries(value) : []
}

export function envelope(command: string, result: CommandResult) {
  return { ok: result.exitCode === 0, command, data: result.data, errors: result.errors }
}
