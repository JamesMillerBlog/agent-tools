// @ts-check
import { randomBytes } from 'node:crypto';

/**
 * Atomic tmpfs secret writer executed inside the container via `docker exec -i <cid> sh -c <cmd> write-secret <name>`.
 * Fails if /run/sdlc is not mounted as tmpfs. Never puts secret bytes in argv.
 */
export const SECRET_WRITE_CMD =
  'set -eu; test "$(stat -f -c %T /run/sdlc)" = tmpfs; umask 077; cat > /run/sdlc/.$1.new; chmod 600 /run/sdlc/.$1.new; chown agent:agent /run/sdlc/.$1.new; mv /run/sdlc/.$1.new /run/sdlc/$1';

export const DEFAULT_SWEEP_MAX_AGE_MS = 12 * 60 * 60 * 1000;

const REPO_RE = /^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9_.-]+$/;
const TICKET_RE = /^JAM-\d+$/;
const BASE_SHA_RE = /^[a-f0-9]{40}$/;
const CID_RE = /^[a-f0-9]{64}$/;
const DIGEST_RE = /sha256:[a-f0-9]{64}/;
const TOKEN_RE = /\b(?:ghs_|github_pat_|gho_|ghu_)[A-Za-z0-9_]+/g;

/**
 * Redacts GitHub token prefixes from error or log strings.
 * @param {unknown} value
 * @returns {string}
 */
export function redactTokens(value) {
  return String(value ?? '').replace(TOKEN_RE, '[REDACTED]');
}

/**
 * Validates a GitHub `owner/name` repository string.
 * @param {string} repo
 * @returns {string}
 */
export function validateTargetRepo(repo) {
  if (typeof repo !== 'string' || !REPO_RE.test(repo)) {
    throw new Error(`invalid target repository: ${redactTokens(repo)}`);
  }
  return repo;
}

/**
 * @param {string} ticket
 * @returns {string}
 */
function validateTicket(ticket) {
  if (typeof ticket !== 'string' || !TICKET_RE.test(ticket)) {
    throw new Error(`invalid ticket id: ${redactTokens(ticket)}`);
  }
  return ticket;
}

/**
 * @param {string} base
 * @returns {string}
 */
function validateBase(base) {
  if (typeof base !== 'string' || !BASE_SHA_RE.test(base)) {
    throw new Error('invalid base commit sha (expected 40 lowercase hex chars)');
  }
  return base;
}

/**
 * @param {string} id
 * @returns {string}
 */
function validateContainerId(id) {
  if (typeof id !== 'string' || !CID_RE.test(id)) {
    throw new Error('invalid container id (expected 64 lowercase hex chars)');
  }
  return id;
}

/**
 * @typedef {(command: string, args: string[], input?: string) => Promise<string>} Execute
 */

/**
 * Resolves both the full repository-qualified `repo@sha256:<64-hex>` image reference
 * and its bare `sha256:<64-hex>` digest for a recipe image ref.
 * @param {Execute} execute
 * @param {string} imageRef
 * @returns {Promise<{ ref: string, digest: string }>}
 */
async function resolvePinnedImageRef(execute, imageRef) {
  if (typeof imageRef !== 'string' || !imageRef.trim()) {
    throw new Error('image reference is required');
  }
  let raw;
  try {
    raw = await execute('docker', [
      'image',
      'inspect',
      '--format',
      '{{index .RepoDigests 0}}',
      imageRef.trim(),
    ]);
  } catch (err) {
    throw new Error(
      `failed to inspect image ${redactTokens(imageRef)}: ${redactTokens(err instanceof Error ? err.message : err)}`,
    );
  }
  const ref = String(raw ?? '').trim();
  const match = ref.match(DIGEST_RE);
  if (!match) {
    throw new Error(`image is not pinned to a sha256 digest: ${redactTokens(imageRef)}`);
  }
  return { ref, digest: match[0] };
}

/**
 * Resolves the immutable `sha256:<64-hex>` image digest for a recipe image ref.
 * @param {Execute} execute
 * @param {string} imageRef
 * @returns {Promise<string>}
 */
export async function resolvePinnedImage(execute, imageRef) {
  const { digest } = await resolvePinnedImageRef(execute, imageRef);
  return digest;
}

/**
 * Mints a single-repo GitHub App installation token on the host via `sdlc token mint --repo <repo> --raw`.
 * Never logs or exposes token contents in error messages.
 * @param {Execute} execute
 * @param {{ repo: string, sdlcBin: string }} input
 * @returns {Promise<string>}
 */
export async function mintRepoToken(execute, { repo, sdlcBin }) {
  validateTargetRepo(repo);
  if (typeof sdlcBin !== 'string' || !sdlcBin.trim()) {
    throw new Error('sdlcBin path is required to mint a repository token');
  }
  let raw;
  try {
    raw = await execute('node', [sdlcBin, 'token', 'mint', '--repo', repo, '--raw']);
  } catch (err) {
    throw new Error(
      `failed to mint installation token for ${repo}: ${redactTokens(err instanceof Error ? err.message : err)}`,
    );
  }
  const token = String(raw ?? '').trim();
  if (!token) {
    throw new Error(`minted empty installation token for ${repo}`);
  }
  return token;
}

/**
 * Verifies `/run/sdlc/attest.cert` inside `id` is bound strictly to `(repo, id)`.
 * Rejects shared or mismatched containers (e.g. a container certified for another repo).
 * @param {Execute} execute
 * @param {{ id: string, repo: string }} input
 * @returns {Promise<{ repo: string, cid: string, pub?: string, nbf?: number, exp?: number }>}
 */
export async function assertContainerBoundToRepo(execute, { id, repo }) {
  validateContainerId(id);
  validateTargetRepo(repo);
  let raw;
  try {
    raw = await execute('docker', [
      'exec',
      '--user',
      'agent',
      id,
      'cat',
      '/run/sdlc/attest.cert',
    ]);
  } catch {
    throw new Error(
      `container ${id.slice(0, 12)} has no readable /run/sdlc/attest.cert; use a fresh container bound to ${repo}`,
    );
  }
  let cert;
  try {
    cert = JSON.parse(String(raw ?? ''));
  } catch {
    throw new Error(
      `container ${id.slice(0, 12)} has invalid attestation cert JSON; use a fresh container bound to ${repo}`,
    );
  }
  if (!cert || typeof cert !== 'object' || cert.repo !== repo || cert.cid !== id) {
    const foundRepo = cert && typeof cert === 'object' ? String(cert.repo ?? 'unknown') : 'unknown';
    throw new Error(
      `container repo binding mismatch: expected ${repo} for ${id.slice(0, 12)}, found ${foundRepo}; refusing shared container reuse — use a fresh container`,
    );
  }
  return cert;
}

/**
 * Verifies `/run/sdlc/proof-context.json` inside `id` matches `(repo, ticket, base)`.
 * @param {Execute} execute
 * @param {{ id: string, repo: string, ticket: string, base: string }} input
 * @returns {Promise<void>}
 */
async function assertProofContextMatches(execute, { id, repo, ticket, base }) {
  let raw;
  try {
    raw = await execute('docker', [
      'exec',
      '--user',
      'agent',
      id,
      'cat',
      '/run/sdlc/proof-context.json',
    ]);
  } catch {
    throw new Error('provisioned /run/sdlc/proof-context.json could not be read back');
  }
  let ctx;
  try {
    ctx = JSON.parse(String(raw ?? ''));
  } catch {
    throw new Error('provisioned /run/sdlc/proof-context.json is not valid JSON');
  }
  if (!ctx || typeof ctx !== 'object' || ctx.repo !== repo || ctx.ticket !== ticket || ctx.base !== base) {
    throw new Error(
      `proof-context.json mismatch: expected (${repo}, ${ticket}, ${base})`,
    );
  }
}

/**
 * Idempotently removes an ephemeral container via `docker rm -f <id>`, destroying its tmpfs secrets.
 * @param {{ execute: Execute, id: string }} input
 * @returns {Promise<void>}
 */
export async function teardownWorkspaceContainer({ execute, id }) {
  if (!id || typeof id !== 'string') return;
  try {
    await execute('docker', ['rm', '-f', id]);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/no such container/i.test(msg)) return;
    throw new Error(`failed to remove container ${id.slice(0, 12)}: ${redactTokens(msg)}`);
  }
}

/**
 * Sweeps orphaned `label=sdlc.ephemeral=true` containers older than `maxAgeMs`.
 * @param {{ execute: Execute, maxAgeMs?: number, now?: number }} input
 * @returns {Promise<{ removed: string[] }>}
 */
export async function sweepStaleContainers({
  execute,
  maxAgeMs = DEFAULT_SWEEP_MAX_AGE_MS,
  now = Date.now(),
}) {
  const raw = await execute('docker', [
    'ps',
    '-a',
    '--filter',
    'label=sdlc.ephemeral=true',
    '--format',
    '{{.ID}}',
  ]);
  const ids = String(raw ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  const removed = [];
  for (const id of ids) {
    let createdRaw;
    try {
      createdRaw = await execute('docker', ['inspect', '--format', '{{.Created}}', id]);
    } catch {
      continue;
    }
    const createdMs = Date.parse(String(createdRaw ?? '').trim());
    if (!Number.isFinite(createdMs)) continue;
    if (now - createdMs > maxAgeMs) {
      await teardownWorkspaceContainer({ execute, id });
      removed.push(id);
    }
  }
  return { removed };
}

/**
 * Creates and provisions a fresh ephemeral workspace container bound strictly to `(repo, ticket, base)`:
 * 1. Validates target repo, ticket, and base SHA.
 * 2. Resolves immutable image digest.
 * 3. Starts container with tmpfs `/run/sdlc`, `--cap-drop=ALL`, `--security-opt=no-new-privileges`, and ephemeral labels.
 * 4. Mints a single-repo token and writes it to `/run/sdlc/token` via stdin.
 * 5. Generates an ephemeral Ed25519 key inside the container and signs `/run/sdlc/attest.cert` via host CA (fail closed).
 * 6. Provisions `/run/sdlc/proof-context.json` directly via `provisionProofContextFn`.
 * 7. Confirms cert and proof-context bindings before returning (never returns the raw token).
 *
 * On any error after `docker run`, the container is immediately removed via `teardownWorkspaceContainer`.
 *
 * @param {{
 *   execute: Execute,
 *   repo: string,
 *   ticket: string,
 *   base: string,
 *   imageRef: string,
 *   sdlcBin: string,
 *   provisionAttestationFn: (input: any) => Promise<{ issued: boolean, reason?: string, exp?: number }>,
 *   provisionProofContextFn: (input: any) => Promise<any>,
 *   onContainerCreated?: (id: string) => void,
 *   now?: number,
 *   env?: NodeJS.ProcessEnv,
 * }} input
 * @returns {Promise<{ id: string, name: string, repo: string, ticket: string, base: string, image: string, certExp: number | undefined }>}
 */
export async function createWorkspaceContainer({
  execute,
  repo,
  ticket,
  base,
  imageRef,
  sdlcBin,
  provisionAttestationFn,
  provisionProofContextFn,
  onContainerCreated,
  now = Date.now(),
  env,
}) {
  validateTargetRepo(repo);
  validateTicket(ticket);
  validateBase(base);

  const { ref: pinnedImageRef, digest: image } = await resolvePinnedImageRef(execute, imageRef);
  const repoSlug = repo.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const name = `sdlc-${repoSlug}-${ticket.toLowerCase()}-${randomBytes(4).toString('hex')}`;

  const cidRaw = await execute('docker', [
    'run',
    '-d',
    '--name',
    name,
    '--label',
    'sdlc.ephemeral=true',
    '--label',
    `sdlc.repo=${repo}`,
    '--label',
    `sdlc.ticket=${ticket}`,
    '--mount',
    'type=tmpfs,destination=/run/sdlc,tmpfs-size=16m,tmpfs-mode=0700',
    '--cap-drop=ALL',
    '--cap-add=CHOWN',
    '--cap-add=DAC_OVERRIDE',
    '--cap-add=FOWNER',
    '--security-opt=no-new-privileges',
    pinnedImageRef,
    'sleep',
    'infinity',
  ]);
  const cid = validateContainerId(String(cidRaw ?? '').trim());
  if (typeof onContainerCreated === 'function') {
    onContainerCreated(cid);
  }

  try {
    await execute('docker', [
      'exec',
      cid,
      'sh',
      '-c',
      'chown agent:agent /run/sdlc && chmod 0700 /run/sdlc',
    ]);

    const token = await mintRepoToken(execute, { repo, sdlcBin });
    await execute(
      'docker',
      ['exec', '-i', cid, 'sh', '-c', SECRET_WRITE_CMD, 'write-secret', 'token'],
      token,
    );

    const attest = await provisionAttestationFn({
      execute,
      id: cid,
      repo,
      now,
      secretWrite: SECRET_WRITE_CMD,
      generate: true,
    });
    if (!attest || !attest.issued) {
      throw new Error(
        redactTokens(
          attest?.reason || 'attestation CA signing unavailable; failing closed and removing container',
        ),
      );
    }

    await provisionProofContextFn({
      id: cid,
      repo,
      base,
      ticket,
      image,
      githubToken: token,
      env,
      now,
      execute,
    });

    await assertContainerBoundToRepo(execute, { id: cid, repo });
    await assertProofContextMatches(execute, { id: cid, repo, ticket, base });

    return {
      id: cid,
      name,
      repo,
      ticket,
      base,
      image,
      certExp: attest.exp,
    };
  } catch (err) {
    await teardownWorkspaceContainer({ execute, id: cid });
    throw err;
  }
}
