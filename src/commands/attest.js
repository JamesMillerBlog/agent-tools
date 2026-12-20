// @ts-check
import { failure, success } from '../lib/json.js'
import { caPublic, initCa } from '../lib/attest-host.js'
import { runProcess } from './token.js'

/**
 * Host-only CA management. Never prints a private key: `ca-init` and `pub` print the public key only.
 * @param {string[]} args
 * @param {unknown} _context
 * @param {{execute?: import('../lib/attest-host.js').Execute, platform?: string}} [dependencies]
 */
export async function run(args, _context, dependencies = {}) {
  if (args.length !== 1 || !['ca-init', 'pub'].includes(args[0])) return failure('usage: sdlc attest ca-init | pub', 2)
  if ((dependencies.platform ?? process.platform) !== 'darwin') return failure('attestation CA needs the macOS Keychain', 1)
  const execute = dependencies.execute ?? ((command, argv, input) => runProcess(command, argv, input))
  try {
    const publicKey = args[0] === 'ca-init' ? await initCa(execute) : await caPublic(execute)
    return success({ public_key: publicKey, install: 'write this value to rules/attest-ca.pub via an admin PR, rebuild the image, bump image.lock and gate.yml' })
  } catch (error) {
    return failure(error instanceof Error && error.message.startsWith('A CA key already exists') ? error.message : 'CA operation failed; check Keychain access', 1)
  }
}
