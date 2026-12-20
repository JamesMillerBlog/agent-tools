// @ts-check

/**
 * Host-side token keep-alive loop for one recipe container. The App PEM stays on the host; the
 * fresh installation token is written into the container tmpfs (/run/sdlc/token) by `refreshOnce`.
 * Nothing here ever sees or logs a token: refreshOnce returns only {token_expires_at}.
 * Consumers in the container (git credential helper, sdlc pr, askpass) read the file on every call,
 * so a replaced file takes effect immediately.
 *
 * @param {{
 *   refreshOnce: () => Promise<{token_expires_at: string, attestation?: {renewed: boolean, error?: string}}>,
 *   alive: () => Promise<boolean>,
 *   sleep: (ms: number) => Promise<void>,
 *   now: () => number,
 *   log: (message: string) => void,
 *   firstDueMs?: number, leadMs?: number, pollMs?: number, retryMs?: number, maxFailures?: number,
 * }} options
 * @returns {Promise<{stopped: 'container gone' | 'failures', refreshes: number}>}
 */
export async function watchToken({ refreshOnce, alive, sleep, now, log, firstDueMs = 40 * 60_000, leadMs = 10 * 60_000, pollMs = 30_000, retryMs = 60_000, maxFailures = 5 }) {
  let due = now() + firstDueMs
  let failures = 0
  let refreshes = 0
  while (await alive()) {
    if (now() >= due) {
      try {
        const result = await refreshOnce()
        const expires = Date.parse(result.token_expires_at)
        due = Number.isFinite(expires) && expires > now() ? Math.max(now() + 60_000, expires - leadMs) : now() + firstDueMs
        failures = 0
        refreshes++
        log(`refreshed; attestation ${result.attestation?.error ? 'renewal failed' : result.attestation?.renewed ? 'renewed' : 'current'}; next at ${new Date(due).toISOString()}`)
      } catch {
        failures++
        log(`refresh failed (${failures}/${maxFailures})`)
        if (failures >= maxFailures) return { stopped: 'failures', refreshes }
        due = now() + retryMs
      }
    }
    await sleep(Math.max(1000, Math.min(pollMs, due - now())))
  }
  return { stopped: 'container gone', refreshes }
}
