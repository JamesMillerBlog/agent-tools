// @ts-check
import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { extname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseSections, SECTION_TITLES, sectionProblem } from '../lib/pr-body.js'
import { TICKET } from '../lib/contract-format.js'
import { REQ_ID } from '../lib/proof-record.js'

const root = fileURLToPath(new URL('../../', import.meta.url))

/**
 * Never echo subprocess stderr: credentials and private terms may appear there.
 * @param {string} command
 * @param {string[]} args
 * @param {string | Buffer | undefined} input
 * @param {NodeJS.ProcessEnv} env
 * @returns {Promise<string>}
 */
function execute(command, args, input, env) {
  return new Promise((accept, reject) => {
    const child = spawn(command, args, { cwd: root, env, stdio: ['pipe', 'pipe', 'pipe'] })
    let output = ''
    child.stdout.on('data', chunk => { output += chunk })
    child.stderr.resume()
    child.stdin.on('error', () => {})
    const timer = setTimeout(() => child.kill('SIGKILL'), 600_000)
    timer.unref()
    child.on('error', () => { clearTimeout(timer); reject(new Error(`${command} could not start`)) })
    child.on('close', code => {
      clearTimeout(timer)
      if (code === 0) accept(output)
      else reject(new Error(`${command} failed (exit ${code}); subprocess output withheld`))
    })
    child.stdin.end(input)
  })
}

/**
 * Host orchestration only. All remote writes run inside the recipe container.
 * @param {string[]} args
 * @param {{env?: NodeJS.ProcessEnv, execute?: (command: string, args: string[], input?: string | Buffer, env?: NodeJS.ProcessEnv) => Promise<string>}} dependencies
 */
export async function publish(args, dependencies = {}) {
  const env = { ...(dependencies.env ?? process.env) }
  // Never forward host GitHub credentials. Recipe mints its own app token.
  delete env.GH_TOKEN
  delete env.GITHUB_TOKEN
  delete env.SDLC_PUBLIC_CLONE
  delete env.SDLC_REPO_REF
  delete env.ORCA_REPO_REF
  const run = (command, argv, input, callEnv = env) => (dependencies.execute ?? execute)(command, argv, input, callEnv)
  const branch = args.shift()
  if (!branch || branch.startsWith('-')) throw new Error('Usage: push-from-container.sh <local-branch> [--title text] [--reqs REQ-1,REQ-2] [--image-lock path] [--proof file ...] [--lease expected-head-sha] (--summary text --verification text --risks text | --body-file file)')
  let title
  let reqs = ''
  let imageLock
  let lease = ''
  const proofPaths = []
  /** @type {{summary: string, verification: string, risks: string}} */
  const sections = { summary: '', verification: '', risks: '' }
  let bodyFile = ''
  const seen = new Set()
  while (args.length) {
    const flag = args.shift()
    const value = args.shift()
    if (!flag || !['--title', '--reqs', '--image-lock', '--proof', '--summary', '--verification', '--risks', '--body-file', '--lease'].includes(flag) || (seen.has(flag) && flag !== '--proof') || !value) throw new Error('Invalid or repeated publish option')
    seen.add(flag)
    if (flag === '--title') title = value
    else if (flag === '--reqs') reqs = value
    else if (flag === '--proof') proofPaths.push(value)
    else if (flag === '--summary') sections.summary = value
    else if (flag === '--verification') sections.verification = value
    else if (flag === '--risks') sections.risks = value
    else if (flag === '--body-file') bodyFile = value
    else if (flag === '--lease') lease = value
    else imageLock = value
  }
  if (reqs && !reqs.split(',').every(id => REQ_ID.test(id))) throw new Error('Invalid --reqs identifier')
  if (lease && !/^[a-f0-9]{40}$/.test(lease)) throw new Error('Lease requires the expected 40-character remote head SHA')
  // Real PR body text is mandatory (same rules as the gate). Check before any container work.
  if (bodyFile) {
    const parsed = parseSections(await readFile(resolve(bodyFile), 'utf8'))
    for (const key of /** @type {const} */ (['summary', 'verification', 'risks'])) if (!sections[key]) sections[key] = (parsed[key] ?? '').trim()
  }
  const problems = /** @type {const} */ (['summary', 'verification', 'risks']).flatMap(key => sectionProblem(key, sections[key] || undefined)?.replace(/section is missing; add .*$/, `not provided; pass --${key} text or --body-file with a "## ${SECTION_TITLES[key]}" section`) ?? [])
  if (problems.length) throw new Error(`PR body needs real text: ${problems.join('; ')}`)
  if (imageLock) {
    const lock = await readFile(resolve(imageLock), 'utf8')
    const digest = lock.match(/^digest:\s*(sha256:[a-f0-9]{64})\s*$/m)?.[1]
    if (!digest) throw new Error('Image lock override requires a published sha256 digest')
    env.SDLC_IMAGE = `ghcr.io/jamesmillerblog/agent-tools/sdlc@${digest}`
  }
  // Read proof bytes before provisioning; transfer only through Docker stdin.
  const proofs = await Promise.all(proofPaths.map(async path => ({
    ext: extname(path).toLowerCase() === '.json' ? '.json' : '.md',
    content: await readFile(resolve(path)),
  })))
  await run('git', ['check-ref-format', '--branch', branch])
  if (['main', 'master', 'sdlc-proofs'].includes(branch)) throw new Error('Feature branch required')
  const ref = `refs/heads/${branch}`
  await run('git', ['rev-parse', '--verify', ref])
  const message = await run('git', ['log', '-1', '--format=%B', ref])
  const tickets = [...new Set(`${branch}\n${message}`.match(/\bJAM-\d+\b/gi)?.map(ticket => ticket.toUpperCase()) ?? [])]
  if (tickets.length !== 1 || !TICKET.test(tickets[0])) throw new Error('Branch or latest commit must identify exactly one JAM ticket')
  const origin = (await run('git', ['remote', 'get-url', 'origin'])).trim()
  const match = /^(?:https:\/\/github\.com\/|git@github\.com:)([\w.-]+\/[\w.-]+?)(?:\.git)?$/.exec(origin)
  if (!match) throw new Error('Credential-free GitHub origin required')
  env.SDLC_REPO = match[1]
  env.ORCA_VM_INSTANCE_ID = `publish-${process.pid}-${Date.now()}`
  const dir = await mkdtemp(join(tmpdir(), 'sdlc-publish-'))
  const bundle = join(dir, 'branch.bundle')
  let attempted = false
  try {
    await run('git', ['bundle', 'create', bundle, ref])
    attempted = true
    const created = JSON.parse(await run(process.execPath, [join(root, 'bin/sdlc'), 'recipe', 'create', 'mac-docker'], undefined, { ...env, SDLC_TICKET: tickets[0] }))
    const id = created.userData?.containerId
    const project = created.connection?.projectRoot
    if (!/^[a-f0-9]{64}$/.test(id ?? '') || !/^\/work\/[\w.-]+$/.test(project ?? '')) throw new Error('Invalid recipe result')
    /** @param {string[]} argv @param {string | Buffer} [input] */
    const inside = (argv, input) => run('docker', ['exec', ...(input ? ['-i'] : []), '--user', 'agent', '--workdir', project, id, ...argv], input)
    await inside(['sh', '-c', 'umask 077; cat > /tmp/sdlc-publish.bundle'], await readFile(bundle))
    await inside(['git', 'fetch', '/tmp/sdlc-publish.bundle', `${ref}:${ref}`])
    await inside(['git', 'checkout', branch])
    await inside(['rm', '-f', '/tmp/sdlc-publish.bundle'])
    const proofArgs = []
    for (const [index, proof] of proofs.entries()) {
      const ext = proof.ext === '.json' ? '.json' : '.md'
      const path = `/tmp/sdlc-proof-${index}${ext}`
      await inside(['sh', '-c', 'umask 077; cat > "$1"', 'write-proof', path], proof.content)
      proofArgs.push('--proof', path)
    }
    const rawContext = (await inside(['node', '--input-type=module', '-e', 'import fs from "node:fs";const p="/run/sdlc/proof-context.json";if(!fs.existsSync(p))process.exit(0);process.stdout.write(fs.readFileSync(p,"utf8"));'])).trim()
    /** @type {string[] | null} */
    let contractReqs = null
    if (rawContext) {
      let parsedContext
      try {
        parsedContext = JSON.parse(rawContext)
      } catch {
        throw new Error('Container proof-context.json is malformed')
      }
      if (parsedContext?.contract) {
        if (!parsedContext.requirements || typeof parsedContext.requirements !== 'object' || Array.isArray(parsedContext.requirements)) {
          throw new Error('Container proof-context.json requirements invalid')
        }
        const keys = Object.keys(parsedContext.requirements)
        if (!keys.length || !keys.every(id => REQ_ID.test(id))) {
          throw new Error('Container proof-context.json requirement IDs invalid')
        }
        contractReqs = keys
      }
    }
    let resolvedReqs = reqs
    if (resolvedReqs && contractReqs) {
      const requested = resolvedReqs.split(',')
      if (requested.some(id => !contractReqs.includes(id))) {
        throw new Error('Explicit --reqs contains requirement ID not declared in approved contract')
      }
    }
    if (!resolvedReqs) {
      resolvedReqs = contractReqs ? contractReqs.join(',') : 'REQ-CONT-01'
    }
    // Run checked-out CLI so bootstrapping does not depend on stale image tools.
    // Its privacy gate scans proofs before any remote publication.
    const result = JSON.parse(await inside(['node', 'bin/sdlc', 'pr', 'open', '--ticket', tickets[0], '--reqs', resolvedReqs, '--summary', sections.summary, '--verification', sections.verification, '--risks', sections.risks, ...(title ? ['--title', title] : []), ...(lease ? ['--lease', lease] : []), ...proofArgs, '--json']))
    if (!result.ok || !/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/.test(result.data?.url ?? '')) throw new Error('PR command did not return a PR URL')
    return result.data.url
  } finally {
    try {
      if (attempted) await run(process.execPath, [join(root, 'bin/sdlc'), 'recipe', 'destroy', 'mac-docker', '--json'])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  publish(process.argv.slice(2)).then(url => console.log(url)).catch(error => {
    console.error(error.message)
    process.exitCode = 1
  })
}
