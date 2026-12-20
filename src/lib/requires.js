// @ts-check
import { verifyContainment } from './proof.js'

/**
 * PR body markers: `<!-- sdlc:requires NAME [NAME...] -->`, repeatable. Anything
 * between the keyword and `-->` is taken as names; an empty marker yields ''
 * so it fails closed as an unknown dependency.
 * @param {string} body @returns {string[]}
 */
export function parseRequires(body) {
  const names = []
  for (const match of body.matchAll(/<!--\s*sdlc:requires(?![\w-])([^]*?)-->/g)) {
    const tokens = match[1].trim().split(/\s+/).filter(Boolean)
    for (const token of tokens.length ? tokens : ['']) if (!names.includes(token)) names.push(token)
  }
  return names
}

/**
 * Registry: dependency name -> how to decide it is met and what satisfies it.
 * @type {Record<string, {satisfiedBy: string, check: (fetchImpl: typeof fetch) => Promise<{met: boolean, problems: string[]}>}>}
 */
export const registry = {
  'containment-proof': {
    satisfiedBy: 'proofs/containment.json on agent-tools main with schema 1, all four layers pass, and image_digest equal to the current image.lock digest (check with: sdlc proof verify containment)',
    check: fetchImpl => verifyContainment(fetchImpl),
  },
}

/**
 * @param {string[]} names @param {typeof fetch} [fetchImpl]
 * @returns {Promise<{name: string, status: string, message: string}[]>}
 */
export async function evaluateRequires(names, fetchImpl = fetch) {
  return Promise.all(names.map(async name => {
    const checkName = `requires:${name}`
    const entry = Object.hasOwn(registry, name) ? registry[name] : undefined
    if (!entry) {
      return { name: checkName, status: 'fail', message: `unknown dependency "${name}" (known: ${Object.keys(registry).join(', ')}); failing closed` }
    }
    try {
      const result = await entry.check(fetchImpl)
      return result.met
        ? { name: checkName, status: 'pass', message: `dependency ${name} met` }
        : { name: checkName, status: 'fail', message: `dependency ${name} not met: ${result.problems.join('; ')}. Satisfied by: ${entry.satisfiedBy}` }
    } catch {
      return { name: checkName, status: 'fail', message: `dependency ${name} could not be checked; failing closed` }
    }
  }))
}
