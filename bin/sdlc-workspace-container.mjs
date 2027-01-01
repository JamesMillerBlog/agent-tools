#!/usr/bin/env node
// @ts-check
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { provisionAttestation } from '../src/lib/attest-host.js';
import { provisionContractProofContext } from './provision-proof-context.mjs';
import {
  DEFAULT_SWEEP_MAX_AGE_MS,
  createWorkspaceContainer,
  redactTokens,
  sweepStaleContainers,
  teardownWorkspaceContainer,
} from '../src/lib/workspace-container.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const DEFAULT_SDLC_BIN = join(HERE, 'sdlc');

/**
 * Executes a host command with optional stdin, returning stdout.
 * @param {string} command
 * @param {string[]} args
 * @param {string} [input]
 * @returns {Promise<string>}
 */
function hostExecute(command, args, input) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
    });
    const out = [];
    const err = [];
    child.stdout.on('data', (chunk) => out.push(chunk));
    child.stderr.on('data', (chunk) => err.push(chunk));
    child.on('error', (error) => reject(error));
    child.on('close', (code) => {
      if (code === 0) {
        resolve(Buffer.concat(out).toString('utf8'));
      } else {
        const stderr = Buffer.concat(err).toString('utf8').trim();
        reject(
          new Error(
            redactTokens(stderr || `${command} exited with code ${code}`),
          ),
        );
      }
    });
    if (input !== undefined && child.stdin) {
      child.stdin.on('error', () => {});
      child.stdin.end(input);
    }
  });
}

/**
 * @param {string[]} argv
 * @returns {Record<string, string>}
 */
function parseFlags(argv) {
  /** @type {Record<string, string>} */
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) {
      throw new Error(`unexpected positional argument: ${redactTokens(arg)}`);
    }
    const key = arg.slice(2);
    const val = argv[i + 1];
    if (val === undefined || val.startsWith('--')) {
      throw new Error(`missing value for --${key}`);
    }
    flags[key] = val;
    i++;
  }
  return flags;
}

/**
 * @param {string} name
 * @param {Record<string, string>} flags
 * @returns {string}
 */
function requireFlag(flags, name) {
  const val = flags[name];
  if (!val) throw new Error(`missing required flag --${name}`);
  return val;
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  if (!command) {
    throw new Error('usage: sdlc-workspace-container.mjs <create|teardown|sweep> [flags]');
  }
  const flags = parseFlags(rest);

  if (command === 'create') {
    const repo = requireFlag(flags, 'repo');
    const ticket = requireFlag(flags, 'ticket');
    const base = requireFlag(flags, 'base');
    const imageRef = requireFlag(flags, 'image');
    const sdlcBin = flags['sdlc-bin'] || DEFAULT_SDLC_BIN;

    /** @type {string | null} */
    let activeCid = null;
    let tearingDown = false;
    const handleSignal = async (/** @type {'SIGINT' | 'SIGTERM'} */ sig) => {
      if (tearingDown) return;
      tearingDown = true;
      const code = sig === 'SIGINT' ? 130 : 143;
      if (activeCid) {
        try {
          await teardownWorkspaceContainer({ execute: hostExecute, id: activeCid });
        } catch (err) {
          process.stderr.write(
            `sdlc-workspace-container: teardown on ${sig} failed: ${redactTokens(err instanceof Error ? err.message : err)}\n`,
          );
        }
      }
      process.exit(code);
    };
    const onSigint = () => { void handleSignal('SIGINT'); };
    const onSigterm = () => { void handleSignal('SIGTERM'); };
    process.on('SIGINT', onSigint);
    process.on('SIGTERM', onSigterm);

    try {
      const created = await createWorkspaceContainer({
        execute: hostExecute,
        repo,
        ticket,
        base,
        imageRef,
        sdlcBin,
        provisionAttestationFn: provisionAttestation,
        provisionProofContextFn: (input) =>
          provisionContractProofContext({
            id: input.id,
            repo: input.repo,
            base: input.base,
            ticket: input.ticket,
            image: input.image,
            githubToken: input.githubToken,
            env: input.env ?? process.env,
            now: typeof input.now === 'function' ? input.now : () => input.now,
          }),
        onContainerCreated: (cid) => {
          activeCid = cid;
        },
      });
      activeCid = null;
      process.stdout.write(`${JSON.stringify(created)}\n`);
    } finally {
      process.removeListener('SIGINT', onSigint);
      process.removeListener('SIGTERM', onSigterm);
    }
    return;
  }

  if (command === 'teardown') {
    const id = requireFlag(flags, 'id');
    await teardownWorkspaceContainer({ execute: hostExecute, id });
    return;
  }

  if (command === 'sweep') {
    const maxAgeSeconds = flags['max-age-seconds']
      ? Number(flags['max-age-seconds'])
      : DEFAULT_SWEEP_MAX_AGE_MS / 1000;
    if (!Number.isFinite(maxAgeSeconds) || maxAgeSeconds < 0) {
      throw new Error('invalid --max-age-seconds value');
    }
    const result = await sweepStaleContainers({
      execute: hostExecute,
      maxAgeMs: maxAgeSeconds * 1000,
    });
    process.stdout.write(`${JSON.stringify(result)}\n`);
    return;
  }

  throw new Error(`unknown command: ${redactTokens(command)}`);
}

main().catch((err) => {
  const msg = redactTokens(err instanceof Error ? err.message : err);
  process.stderr.write(`sdlc-workspace-container: ${msg}\n`);
  process.exit(1);
});
