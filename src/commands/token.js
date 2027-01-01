// @ts-check
import { spawn } from 'node:child_process'
import { createPrivateKey, randomBytes, sign, timingSafeEqual } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { configPath } from '../lib/sdlc-config.js'

export const PERMISSIONS = Object.freeze({
  contents: 'write', pull_requests: 'write', metadata: 'read',
  checks: 'read', statuses: 'read', actions: 'read',
})
export const READ_ONLY_PERMISSIONS = Object.freeze({
  contents: 'read', pull_requests: 'read', metadata: 'read',
})
const SERVICE = 'sdlc-worker-app-key'
const ACCOUNT = 'JamesMillerBlog'
const API = 'https://api.github.com'

/**
 * @typedef {(command: string, args: string[], input?: string) => Promise<string>} ProcessRunner
 * @typedef {object} HostOptions
 * @property {Record<string, string | undefined>} [env]
 * @property {typeof fetch} [fetchImpl]
 * @property {() => number} [now]
 * @property {ProcessRunner} [processRunner]
 * @property {string} [platform]
 * @property {boolean} [readOnly]
 * @property {number} [timeoutMs] Approval wait only (test seam).
 */

class TokenError extends Error {
  /** @param {string} message @param {1 | 2} [exitCode] */
  constructor(message, exitCode = 1) { super(message); this.exitCode = exitCode }
}

/** @param {string} [redirectUrl] */
export function appManifest(redirectUrl) {
  return {
    name: 'agent-sdlc-tools', url: 'https://github.com/JamesMillerBlog/agent-tools',
    public: false, description: 'Single-repository SDLC worker',
    hook_attributes: { url: 'https://example.invalid/unused', active: false },
    default_permissions: { ...PERMISSIONS }, default_events: [],
    ...(redirectUrl ? { redirect_url: redirectUrl } : {}),
  }
}

/**
 * Run a subprocess without a shell. Never expose its error text or stdin.
 * @param {string} command
 * @param {string[]} args
 * @param {string} [input]
 * @param {typeof spawn} [spawnImpl]
 * @returns {Promise<string>}
 */
export async function runProcess(command, args, input = '', spawnImpl = spawn) {
  return new Promise((resolve, reject) => {
    const child = spawnImpl(command, args, { stdio: ['pipe', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk })
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
    const timeout = setTimeout(() => {
      child.kill('SIGKILL')
      reject(new TokenError('Local credential or browser command timed out'))
    }, 120_000)
    timeout.unref()
    child.on('error', () => {
      clearTimeout(timeout)
      reject(new TokenError('Local credential or browser command failed'))
    })
    child.stdin.on('error', () => {
      clearTimeout(timeout)
      child.kill('SIGKILL')
      reject(new TokenError('Local credential command input failed'))
    })
    child.on('close', code => {
      clearTimeout(timeout)
      if (code !== 0 || (command === '/usr/bin/security' && /SecKeychain|error:|failed/i.test(stderr))) {
        reject(new TokenError('Keychain or browser command failed; check local access'))
      } else resolve(stdout)
    })
    child.stdin.end(input)
  })
}

/** @param {string} pem @param {ProcessRunner} [processRunner] */
export async function storeKey(pem, processRunner = runProcess) {
  // security -i reads commands from stdin. -X avoids multiline PEM parsing and
  // keeps both the PEM and its reversible hex encoding out of argv and env.
  const hex = Buffer.from(pem).toString('hex')
  await processRunner('/usr/bin/security', ['-i'],
    `add-generic-password -U -s ${SERVICE} -a ${ACCOUNT} -X ${hex}\n`)
}

/** @param {string} path @returns {Promise<Record<string, any>>} */
async function loadConfig(path) {
  try {
    const config = JSON.parse(await readFile(path, 'utf8'))
    if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error()
    return config
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return {}
    throw new TokenError('Cannot read SDLC config; expected a JSON object')
  }
}

/** @param {unknown} value @param {string} name */
function positiveId(value, name) {
  if (!/^[1-9][0-9]*$/.test(String(value ?? ''))) {
    throw new TokenError(`${name} must be a positive integer`, 2)
  }
  return String(value)
}

/** @param {string} path @param {Record<string, unknown>} updates */
async function saveConfig(path, updates) {
  const config = { ...await loadConfig(path), ...updates }
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  const temporary = `${path}.${randomBytes(12).toString('hex')}.tmp`
  try {
    await writeFile(temporary, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600, flag: 'wx' })
    await rename(temporary, path)
  } finally { await rm(temporary, { force: true }) }
  return config
}

/**
 * The App installation may cover more repositories than are SDLC-ready. Mint
 * only for repos James listed in config `allowed_repos` (repos that passed
 * `sdlc setup-repo --check`). Missing, empty or malformed lists fail closed.
 * @param {string} repo @param {unknown} allowed
 */
export function assertAllowedRepo(repo, allowed) {
  if (!Array.isArray(allowed) || allowed.length === 0 || !allowed.every(entry => typeof entry === 'string')) {
    throw new TokenError(`Refusing to mint for ${repo}: SDLC config has no allowed_repos list (fails closed)`)
  }
  if (!allowed.some(entry => entry.toLowerCase() === repo.toLowerCase())) {
    throw new TokenError(`Refusing to mint for ${repo}: not in allowed_repos; add only repos that pass sdlc setup-repo --check`)
  }
}

/**
 * `security find-generic-password -w` prints hex when the stored secret is not
 * plain printable text, as with the multiline PEM saved via `-X`.
 * @param {string} raw
 */
export function keychainPem(raw) {
  const value = raw.trim()
  return /^(?:[0-9a-f]{2})+$/i.test(value) ? Buffer.from(value, 'hex').toString('utf8') : value
}

/** @param {string} appId @param {string} pem @param {number} now */
export function createAppJwt(appId, pem, now) {
  try {
    const key = createPrivateKey(pem)
    if (key.asymmetricKeyType !== 'rsa') throw new Error()
    /** @param {unknown} value */
    const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url')
    const seconds = Math.floor(now / 1000)
    const payload = `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode({ iat: seconds - 60, exp: seconds + 540, iss: appId })}`
    return `${payload}.${sign('RSA-SHA256', Buffer.from(payload), key).toString('base64url')}`
  } catch { throw new TokenError('Worker App private key must be a valid RSA PEM') }
}

/** @param {string} path @param {{fetchImpl?: typeof fetch, jwt?: string, body?: object, method?: string}} [options] */
async function apiRequest(path, { fetchImpl = fetch, jwt, body, method = 'POST' } = {}) {
  let response
  try {
    response = await fetchImpl(`${API}${path}`, {
      method, redirect: 'error', signal: AbortSignal.timeout(30_000),
      headers: {
        Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'sdlc-worker-token', ...(jwt ? { Authorization: `Bearer ${jwt}` } : {}),
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    })
  } catch { throw new TokenError('GitHub request failed (network, redirect, or timeout)') }
  if (!response.ok) throw new TokenError(`GitHub request failed (HTTP ${response.status})`)
  try { return await response.json() }
  catch { throw new TokenError('GitHub returned invalid JSON') }
}

/**
 * Host-only API for recipe create/refresh. Caller must deliver token directly to
 * container tmpfs, never to logs, argv, environment, or a persistent file.
 * @param {string} repo owner/repo, exactly one repository
 * @param {HostOptions} [options]
 */
export async function mintInstallationToken(repo, options = {}) {
  if (typeof repo !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9_.-]+$/.test(repo)) {
    throw new TokenError('mint requires --repo owner/repo (exactly one repository)', 2)
  }
  const [owner, name] = repo.split('/')
  if (name === '.' || name === '..') throw new TokenError('Invalid repository name', 2)
  const config = await loadConfig(configPath(options.env))
  assertAllowedRepo(repo, config.allowed_repos)
  const appId = positiveId(config.app_id, 'Configured app_id')
  const installationId = positiveId(config.installation_id, 'Configured installation_id')
  if ((options.platform ?? process.platform) !== 'darwin') throw new TokenError('Worker token minting requires macOS Keychain')
  const processRunner = options.processRunner || runProcess
  let pem
  try { pem = await processRunner('/usr/bin/security', ['find-generic-password', '-s', SERVICE, '-a', ACCOUNT, '-w']) }
  catch { throw new TokenError('Cannot read worker App key from macOS Keychain') }
  const now = (options.now || Date.now)()
  const jwt = createAppJwt(appId, keychainPem(pem), now)
  // Validate installation owner, since access_tokens accepts repository names,
  // not owner/name pairs. Never silently mint for a different owner's repo.
  const installation = await apiRequest(`/app/installations/${installationId}`, {
    fetchImpl: options.fetchImpl, jwt, method: 'GET',
  })
  if (installation?.account?.login?.toLowerCase() !== owner.toLowerCase() ||
      installation?.app_id?.toString() !== appId) {
    throw new TokenError('Configured installation does not match repository owner and App')
  }
  const perms = options.readOnly ? READ_ONLY_PERMISSIONS : PERMISSIONS
  const result = await apiRequest(`/app/installations/${installationId}/access_tokens`, {
    fetchImpl: options.fetchImpl, jwt, body: { repositories: [name], permissions: { ...perms } },
  })
  const expires = Date.parse(result?.expires_at)
  const repositories = result?.repositories
  const validPermissions = result?.permissions &&
    Object.keys(result.permissions).length === Object.keys(perms).length &&
    Object.entries(perms).every(([key, value]) => result.permissions[key] === value)
  if (typeof result?.token !== 'string' || !result.token || /\s/.test(result.token) ||
      !Number.isFinite(expires) || expires <= now || !validPermissions ||
      !Array.isArray(repositories) || repositories.length !== 1 ||
      repositories[0]?.full_name?.toLowerCase() !== repo.toLowerCase()) {
    throw new TokenError('GitHub returned invalid or overbroad installation token metadata')
  }
  return { token: result.token, token_expires_at: result.expires_at, repo, permissions: { ...perms } }
}

/** @param {string[]} args */
function parseArgs(args) {
  const [command, ...flags] = args
  /** @type {Record<string, string[]>} */
  const allowed = { 'app-manifest': ['--open'], configure: ['--app-id', '--installation-id'], mint: ['--repo', '--raw', '--read-only'] }
  if (!Object.hasOwn(allowed, command)) throw new TokenError('Usage: sdlc token app-manifest [--open] | configure --app-id ID --installation-id ID | mint --repo owner/repo [--raw] [--read-only]', 2)
  /** @type {Record<string, string | boolean>} */
  const values = {}
  for (let i = 0; i < flags.length; i++) {
    const flag = flags[i]
    if (!allowed[command].includes(flag) || Object.hasOwn(values, flag)) throw new TokenError('Unknown or duplicate token option', 2)
    if (flag === '--open' || flag === '--raw' || flag === '--read-only') values[flag] = true
    else {
      if (!flags[i + 1] || flags[i + 1].startsWith('--')) throw new TokenError('Missing token option value', 2)
      values[flag] = flags[++i]
    }
  }
  return { command, values }
}

/** @param {string} value */
const escapeHtml = value => value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')

/** Human-mediated registration. Never called by mint or configure.
 * @param {HostOptions} [options]
 */
export async function openAppManifest(options = {}) {
  if ((options.platform ?? process.platform) !== 'darwin') throw new TokenError('App registration requires macOS Keychain')
  const state = randomBytes(32).toString('hex')
  const processRunner = options.processRunner || runProcess
  const directory = await mkdtemp(join(tmpdir(), 'sdlc-app-'))
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer
  let busy = false
  /** @type {(value: {app_id: string, keychain_service: string}) => void} */
  let settle = () => {}
  /** @type {(error: Error) => void} */
  let fail = () => {}
  /** @type {Promise<{app_id: string, keychain_service: string}>} */
  const outcome = new Promise((resolve, reject) => { settle = resolve; fail = reject })
  // Attach rejection handling before opening browser, which may itself fail.
  void outcome.catch(() => {})
  const server = createServer((request, response) => {
    response.setHeader('Cache-Control', 'no-store')
    response.setHeader('Referrer-Policy', 'no-referrer')
    let url
    try { url = new URL(request.url || '/', 'http://127.0.0.1') }
    catch { response.writeHead(400).end('Invalid request'); return }
    if (request.method !== 'GET' || url.pathname !== '/callback') {
      response.writeHead(404).end('Not found'); return
    }
    const received = Buffer.from(url.searchParams.get('state') || '')
    const expected = Buffer.from(state)
    const code = url.searchParams.get('code')
    if (received.length !== expected.length || !timingSafeEqual(received, expected) ||
        !code || !/^[A-Za-z0-9_-]+$/.test(code) || url.searchParams.getAll('code').length !== 1 ||
        url.searchParams.getAll('state').length !== 1) {
      response.writeHead(400).end('Invalid callback'); return
    }
    if (busy) { response.writeHead(409).end('Callback already used'); return }
    busy = true
    // Approval wait has ended. Conversion and Keychain subprocess have their
    // own bounds; never time out midway and continue storing after cleanup.
    clearTimeout(timer)
    void (async () => {
      try {
        const app = await apiRequest(`/app-manifests/${encodeURIComponent(code)}/conversions`, { fetchImpl: options.fetchImpl })
        const appId = positiveId(app?.id, 'App ID')
        if (typeof app.pem !== 'string') throw new TokenError('GitHub did not return an App private key')
        createAppJwt(appId, app.pem, Date.now())
        await storeKey(app.pem, processRunner)
        // Do not carry an old installation ID into a newly registered App.
        await saveConfig(configPath(options.env), { app_id: appId, installation_id: null })
        response.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' }).end('App key saved to Keychain. Install on blog and agent-tools, then run sdlc token configure.')
        settle({ app_id: appId, keychain_service: SERVICE })
      } catch {
        response.writeHead(500).end('App setup failed. Check SDLC command output; no credentials were printed.')
        fail(new TokenError('App conversion or Keychain/config storage failed; review App settings before retrying'))
      }
    })()
  })
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => resolve(undefined))
    })
    const address = server.address()
    if (!address || typeof address === 'string') throw new TokenError('Cannot start localhost callback')
    const manifest = appManifest(`http://127.0.0.1:${address.port}/callback`)
    const html = `<!doctype html><meta charset="utf-8"><meta name="referrer" content="no-referrer"><title>Register SDLC worker App</title><form method="post" action="https://github.com/settings/apps/new?state=${state}"><input type="hidden" name="manifest" value="${escapeHtml(JSON.stringify(manifest))}"><button>Register GitHub App</button></form><script>document.forms[0].submit()</script>`
    const file = join(directory, 'register.html')
    await writeFile(file, html, { mode: 0o600, flag: 'wx' })
    timer = setTimeout(() => fail(new TokenError('App registration timed out; rerun when ready')), options.timeoutMs ?? 600_000)
    await processRunner('/usr/bin/open', [file])
    return await outcome
  } finally {
    clearTimeout(timer)
    server.closeAllConnections()
    await new Promise(resolve => server.close(() => resolve(undefined)))
    await rm(directory, { recursive: true, force: true })
  }
}

/**
 * T2 router owns formatting/envelope and removes --json before dispatch.
 * --raw writes directly to stdout and returns null data (no extra router text).
 * @param {string[]} args
 * @param {{json?: boolean, cwd?: string, env?: Record<string, string | undefined>, stdout?: (text: string) => void, stderr?: (text: string) => void}} [context]
 * @param {HostOptions} [dependencies] Injectable host services for tests, not CLI flags.
 * @returns {Promise<import('../lib/json.js').CommandResult>}
 */
export async function run(args, context = {}, dependencies = {}) {
  try {
    const { command, values } = parseArgs(args)
    const options = { ...dependencies, env: context.env || process.env }
    /** @type {unknown} */
    let data = null
    if (command === 'app-manifest') data = values['--open'] ? await openAppManifest(options) : { manifest: appManifest() }
    if (command === 'configure') {
      const appId = positiveId(values['--app-id'], '--app-id')
      const installationId = positiveId(values['--installation-id'], '--installation-id')
      const path = configPath(options.env)
      await saveConfig(path, { app_id: appId, installation_id: installationId })
      data = { app_id: appId, installation_id: installationId, config_path: path }
    }
    if (command === 'mint') {
      if (values['--raw'] && context.json) throw new TokenError('--raw cannot be combined with --json', 2)
      const repo = typeof values['--repo'] === 'string' ? values['--repo'] : ''
      const { token, ...metadata } = await mintInstallationToken(repo, { ...options, readOnly: Boolean(values['--read-only']) })
      data = metadata
      if (values['--raw']) {
        const output = context.stdout || (text => { process.stdout.write(text) })
        output(`${token}\n`)
        data = null
      }
    }
    return { data, errors: [], exitCode: 0 }
  } catch (error) {
    return { data: null, errors: [error instanceof TokenError ? error.message : 'Token operation failed; check local configuration and credentials'], exitCode: error instanceof TokenError ? error.exitCode : 1 }
  }
}
