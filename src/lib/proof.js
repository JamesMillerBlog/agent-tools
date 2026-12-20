// @ts-check

/**
 * Containment proof: proofs/containment.json on the default branch of
 * JamesMillerBlog/agent-tools. The repo is public, so raw.githubusercontent.com
 * serves it with no token. Fixed origin and repo; HEAD resolves the default
 * branch. Redirects are refused, bodies capped, requests time out.
 */
const RAW = 'https://raw.githubusercontent.com/JamesMillerBlog/agent-tools/HEAD'
export const PROOF_URL = `${RAW}/proofs/containment.json`
export const LOCK_URL = `${RAW}/image.lock`
const MAX_BYTES = 64 * 1024

export const LAYERS = ['launch', 'credentials', 'merge_backstop', 'detection']
const DIGEST = /^sha256:[0-9a-f]{64}$/

/**
 * Fetch text. Returns {status:'ok',text} | {status:'missing'} | {status:'error',message}.
 * @param {typeof fetch} fetchImpl @param {string} url
 * @returns {Promise<{status: 'ok', text: string} | {status: 'missing'} | {status: 'error', message: string}>}
 */
async function fetchText(fetchImpl, url) {
  let response
  try {
    response = await fetchImpl(url, { redirect: 'error', signal: AbortSignal.timeout(15_000), headers: { 'Cache-Control': 'no-cache' } })
  } catch { return { status: 'error', message: 'request failed' } }
  if (response.status === 404) return { status: 'missing' }
  if (!response.ok) return { status: 'error', message: `HTTP ${response.status}` }
  let text
  try { text = await response.text() } catch { return { status: 'error', message: 'unreadable response' } }
  if (text.length > MAX_BYTES) return { status: 'error', message: 'response too large' }
  return { status: 'ok', text }
}

/**
 * Schema (strict, unknown keys rejected):
 * {schema: 1, image_digest: 'sha256:<64 hex>', test_commit: '<40-64 hex>', date: ISO date,
 *  layers: {launch, credentials, merge_backstop, detection}: {status: 'pass'|'fail', evidence?: string}}
 * @param {unknown} value @returns {string[]} problems, empty when valid
 */
export function validateContainmentProof(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return ['proof must be a JSON object']
  const proof = /** @type {Record<string, any>} */ (value)
  const problems = []
  for (const key of Object.keys(proof)) {
    if (!['schema', 'image_digest', 'test_commit', 'date', 'layers'].includes(key)) problems.push(`unknown key ${key}`)
  }
  if (proof.schema !== 1) problems.push('schema must be 1')
  if (typeof proof.image_digest !== 'string' || !DIGEST.test(proof.image_digest)) problems.push('image_digest must be sha256:<64 hex>')
  if (typeof proof.test_commit !== 'string' || !/^[0-9a-f]{40,64}$/.test(proof.test_commit)) problems.push('test_commit must be a commit SHA')
  if (typeof proof.date !== 'string' || !/^\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:\d{2}))?$/.test(proof.date) || Number.isNaN(Date.parse(proof.date))) {
    problems.push('date must be an ISO date')
  }
  const layers = proof.layers
  if (!layers || typeof layers !== 'object' || Array.isArray(layers)) {
    problems.push('layers must be an object')
  } else {
    for (const key of Object.keys(layers)) if (!LAYERS.includes(key)) problems.push(`unknown layer ${key}`)
    for (const name of LAYERS) {
      const layer = layers[name]
      if (!layer || typeof layer !== 'object' || Array.isArray(layer)) { problems.push(`layer ${name} missing`); continue }
      if (layer.status !== 'pass' && layer.status !== 'fail') problems.push(`layer ${name} status must be pass or fail`)
      if (layer.evidence !== undefined && (typeof layer.evidence !== 'string' || layer.evidence.length > 2000)) problems.push(`layer ${name} evidence must be a string up to 2000 chars`)
      for (const key of Object.keys(layer)) if (key !== 'status' && key !== 'evidence') problems.push(`layer ${name} has unknown key ${key}`)
    }
  }
  return problems
}

/**
 * @param {typeof fetch} [fetchImpl]
 * @returns {Promise<{proof: 'containment', met: boolean, problems: string[], image_digest: string | null, lock_digest: string | null, layers: Record<string, string> | null}>}
 */
export async function verifyContainment(fetchImpl = fetch) {
  /** @type {string[]} */
  const problems = []
  let imageDigest = null
  let lockDigest = null
  let layers = null

  const lock = await fetchText(fetchImpl, LOCK_URL)
  if (lock.status !== 'ok') {
    problems.push(`cannot read image.lock on agent-tools main (${lock.status === 'missing' ? 'not found' : lock.message})`)
  } else {
    const match = /^digest:\s*(sha256:[0-9a-f]{64})\s*$/m.exec(lock.text)
    if (match) lockDigest = match[1]
    else problems.push('image.lock on agent-tools main has no valid digest')
  }

  const file = await fetchText(fetchImpl, PROOF_URL)
  if (file.status === 'missing') {
    problems.push('proofs/containment.json not found on agent-tools main')
  } else if (file.status === 'error') {
    problems.push(`cannot read proofs/containment.json on agent-tools main (${file.message})`)
  } else {
    let parsed
    try { parsed = JSON.parse(file.text) } catch { problems.push('proofs/containment.json is not valid JSON') }
    if (parsed !== undefined) {
      const schemaProblems = validateContainmentProof(parsed)
      if (schemaProblems.length) {
        problems.push(...schemaProblems.map(problem => `proof schema: ${problem}`))
      } else {
        imageDigest = parsed.image_digest
        layers = Object.fromEntries(LAYERS.map(name => [name, parsed.layers[name].status]))
        for (const name of LAYERS) if (parsed.layers[name].status !== 'pass') problems.push(`layer ${name} is ${parsed.layers[name].status}, must be pass`)
        if (lockDigest && imageDigest !== lockDigest) {
          problems.push(`proof image_digest does not match the current image.lock digest (proof ${imageDigest}, lock ${lockDigest}); re-run the proof against the current image`)
        }
      }
    }
  }
  return { proof: 'containment', met: problems.length === 0, problems, image_digest: imageDigest, lock_digest: lockDigest, layers }
}
