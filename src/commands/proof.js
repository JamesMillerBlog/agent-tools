// @ts-check
import { failure, success } from '../lib/json.js'
import { verifyContainment } from '../lib/proof.js'

/**
 * `sdlc proof verify containment`: exit 0 when the containment proof is met,
 * 1 when not (data lists problems), 2 on usage.
 * @param {string[]} args
 * @param {import('../cli.js').CommandContext} _context
 */
export async function run(args, _context) {
  if (args.length !== 2 || args[0] !== 'verify' || args[1] !== 'containment') {
    return failure('usage: sdlc proof verify containment [--json]', 2)
  }
  const result = await verifyContainment()
  return result.met ? success(result) : failure(result.problems, 1, result)
}
