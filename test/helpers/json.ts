import { readFileSync } from 'node:fs'

/** JSON.parse that hands back `unknown`, so callers must narrow (usually with `dig`). */
export function parseJson(text: string): unknown {
  return JSON.parse(text)
}

export function readJson(path: string): unknown {
  return parseJson(readFileSync(path, 'utf8'))
}

export type Envelope = { ok: boolean; command: string; data: unknown; errors: string[] }

/** Parse one CLI envelope. The shape is asserted by the caller's contract checks. */
export function parseEnvelope(text: string): Envelope {
  // reason: callers assert ok, command, data and errors on the result; JSON.parse types it as any.
  return JSON.parse(text) as Envelope
}
