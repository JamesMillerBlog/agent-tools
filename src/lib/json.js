// @ts-check

/**
 * Handlers export run(args, context) and return this result. Errors are public,
 * safe-to-print strings. Do not include credentials or raw upstream responses.
 * Exit codes: 0 success, 1 failed check, 2 usage, 3 pending timeout (pr shepherd).
 * Handlers may throw; the router replaces unexpected exceptions with a generic
 * failure. Handlers must not write stdout in JSON mode; the router owns it.
 * @typedef {{data: unknown, errors: string[], exitCode: 0 | 1 | 2 | 3}} CommandResult
 */

/** @param {unknown} data @returns {CommandResult} */
export function success(data = null) {
  return { data, errors: [], exitCode: 0 }
}

/**
 * @param {string | string[]} errors
 * @param {1 | 2 | 3} [exitCode]
 * @param {unknown} [data]
 * @returns {CommandResult}
 */
export function failure(errors, exitCode = 1, data = null) {
  return { data, errors: Array.isArray(errors) ? errors : [errors], exitCode }
}

/** @param {unknown} value @returns {value is CommandResult} */
export function isCommandResult(value) {
  if (!value || typeof value !== 'object') return false
  const result = /** @type {CommandResult} */ (value)
  return Object.hasOwn(result, 'data') && result.data !== undefined &&
    [0, 1, 2, 3].includes(result.exitCode) && Array.isArray(result.errors) &&
    result.errors.every(error => typeof error === 'string') &&
    (result.exitCode === 0 ? result.errors.length === 0 : result.errors.length > 0)
}

/** @param {string} command @param {CommandResult} result */
export function envelope(command, result) {
  return { ok: result.exitCode === 0, command, data: result.data, errors: result.errors }
}
