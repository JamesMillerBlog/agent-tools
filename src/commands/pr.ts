import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { readFile } from 'node:fs/promises'
import { basename, resolve } from 'node:path'
import type { CommandContext } from '../cli.ts'
import { createGitHub, GitHubError, readToken } from '../lib/github.ts'
import type { ReviewThread } from '../lib/github.ts'
import { dig, failure, success } from '../lib/json.ts'
import type { CommandResult } from '../lib/json.ts'
import { createScope, describeFinding, PrivacyError, scanHistory, scanText } from '../lib/privacy.ts'
import type { Finding } from '../lib/privacy.ts'

const exec = promisify(execFile)
type GitHubApi = ReturnType<typeof createGitHub>
type Check = { name: string; status: string; conclusion: string | null }
const MARKER = '<!-- sdlc:pr v1 -->'
const END = '<!-- /sdlc:pr -->'
class UsageError extends Error {}
class PrivacyRefusal extends Error {
  readonly findings: Finding[]
  constructor(findings: Finding[]) {
    super(`privacy gate refused: ${findings.slice(0, 20).map(describeFinding).join('; ')}`)
    this.findings = findings
  }
}

/**
 * Privacy gate: secrets (gitleaks) and private terms over everything this command
 * would publish: title, body, proof files, and the commits it pushes. Fails closed.
 * Findings carry locations only, never matched text.
 */
export async function privacyScan(
  ctx: CommandContext,
  input: { title?: string; body?: string; proofs?: { name: string; content: Buffer }[]; revs?: string[] },
): Promise<void> {
  const scope = await createScope(ctx, false)
  const findings: Finding[] = []
  if (input.title !== undefined) findings.push(...(await scanText(input.title, 'title', scope)))
  if (input.body !== undefined) findings.push(...(await scanText(input.body, 'body', scope)))
  for (const proof of input.proofs ?? [])
    findings.push(
      ...(await scanText(proof.content, 'proof', scope)).map(finding => ({
        ...finding,
        file: finding.file ?? 'proof',
      })),
    )
  if (input.revs) findings.push(...(await scanHistory(scope, { revs: input.revs })))
  if (findings.length) throw new PrivacyRefusal(findings)
}

async function git(args: string[], ctx: CommandContext): Promise<string> {
  try {
    return (await exec('git', args, { cwd: ctx.cwd, env: ctx.env, timeout: 120_000 })).stdout.trim()
  } catch {
    throw new GitHubError('Git command failed; check branch and origin access')
  }
}

type Options = {
  action: 'open' | 'shepherd'
  number: number
  ticket: string
  reqs: string[]
  proofs: string[]
  base: string
  title: string
  wait: boolean
  timeout: number
  interval: number
}

function parse(args: string[]): Options {
  const [action, ...rest] = args
  if (action !== 'open' && action !== 'shepherd')
    throw new UsageError(
      'Usage: sdlc pr open --ticket JAM-123 --reqs REQ-... [--proof file ...] [--base branch] [--title text] [--wait] | sdlc pr shepherd <number> [--timeout seconds] [--interval seconds]',
    )
  const options: Options = {
    action,
    number: 0,
    ticket: '',
    reqs: [],
    proofs: [],
    base: '',
    title: '',
    wait: false,
    timeout: 600,
    interval: 10,
  }
  if (action === 'shepherd') {
    const number = rest.shift()
    if (!/^[1-9]\d*$/.test(number ?? '') || !Number.isSafeInteger(Number(number)))
      throw new UsageError('PR number must be a positive integer')
    options.number = Number(number)
  }
  const seen = new Set<string>()
  for (let i = 0; i < rest.length; i++) {
    const flag = rest[i] ?? ''
    if (flag === '--wait' && action === 'open' && !seen.has(flag)) {
      options.wait = true
      seen.add(flag)
      continue
    }
    const allowed =
      action === 'open'
        ? ['--ticket', '--reqs', '--proof', '--base', '--title', '--timeout', '--interval']
        : ['--timeout', '--interval']
    if (!allowed.includes(flag) || (seen.has(flag) && !['--proof', '--reqs'].includes(flag)))
      throw new UsageError('Unknown or repeated PR option')
    seen.add(flag)
    const values: string[] = []
    for (let next = rest[i + 1]; next !== undefined && !next.startsWith('--'); next = rest[i + 1]) {
      values.push(next)
      i++
    }
    if (!values.length || (!['--reqs', '--proof'].includes(flag) && values.length !== 1))
      throw new UsageError('PR option requires a value')
    const value = values[0] ?? ''
    if (flag === '--reqs') options.reqs.push(...values.flatMap(item => item.split(',')))
    else if (flag === '--proof') options.proofs.push(...values)
    else if (flag === '--ticket') options.ticket = value
    else if (flag === '--base') options.base = value
    else if (flag === '--title') options.title = value
    else {
      if (
        !/^\d+(\.\d+)?$/.test(value) ||
        !Number.isFinite(Number(value)) ||
        Number(value) > 86400 ||
        (flag === '--interval' && Number(value) === 0)
      )
        throw new UsageError('Polling seconds must be bounded non-negative numbers; interval must be positive')
      options[flag === '--timeout' ? 'timeout' : 'interval'] = Number(value)
    }
  }
  if (
    action === 'open' &&
    (!/^[A-Z][A-Z0-9]*-\d+$/.test(options.ticket) ||
      !options.reqs.length ||
      options.reqs.some(req => !/^REQ-[A-Z0-9]+-\d+$/.test(req)))
  )
    throw new UsageError('open requires --ticket JAM-123 and --reqs REQ-AREA-01')
  return options
}

/** Retain all repository-authored headings/text outside one managed section. */
export function renderBody(template: string, ticket: string, reqs: string[], proofs: string[]): string {
  const starts = template.split(MARKER).length - 1
  const ends = template.split(END).length - 1
  if (starts > 1 || ends > 1 || ends > starts || (ends && template.indexOf(END) < template.indexOf(MARKER)))
    throw new UsageError('Malformed or duplicate SDLC template markers')
  const section = `${MARKER}\n### SDLC\n\nTicket: [${ticket}](https://linear.app/issue/${ticket})\n\nREQs: ${[...new Set(reqs)].join(', ')}\n\nProofs:\n${proofs.length ? proofs.map(url => `- ${url}`).join('\n') : '- None supplied'}\n${END}`
  if (!starts) return `${template}${template.endsWith('\n') ? '\n' : '\n\n'}${section}\n`
  const start = template.indexOf(MARKER)
  // Adoption templates may have an unclosed marker. Preserve all following
  // headings as human prose outside the newly bounded managed section.
  if (!ends) return template.slice(0, start) + section + template.slice(start + MARKER.length)
  return template.slice(0, start) + section + template.slice(template.indexOf(END) + END.length)
}

function repository(remote: string) {
  const match =
    /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(
      remote,
    )
  const [, owner, name] = match ?? []
  if (!owner || !name) throw new UsageError('origin must be a credential-free github.com repository URL')
  return { owner, name, repo: `${owner}/${name}` }
}

function sha(value: unknown): string {
  if (typeof value !== 'string' || !/^[0-9a-f]{40,64}$/.test(value))
    throw new GitHubError('Incomplete GitHub SHA response')
  return value
}

async function uploadProofs(
  api: GitHubApi,
  repo: string,
  number: number,
  proofs: { name: string; content: Buffer }[],
): Promise<string[]> {
  if (!proofs.length) return []
  const root = `/repos/${repo}/git`
  let parent: string | undefined
  let tree: string | undefined
  try {
    const ref = await api.request('GET', `${root}/ref/heads/sdlc-proofs`)
    parent = sha(dig(ref, 'object', 'sha'))
  } catch (error) {
    if (!(error instanceof GitHubError) || error.status !== 404) throw error
  }
  if (parent) tree = sha(dig(await api.request('GET', `${root}/commits/${parent}`), 'tree', 'sha'))
  const entries: { path: string; mode: string; type: string; sha: string }[] = []
  for (const proof of proofs) {
    const blob = await api.request('POST', `${root}/blobs`, {
      content: proof.content.toString('base64'),
      encoding: 'base64',
    })
    entries.push({ path: `${String(number)}/${proof.name}`, mode: '100644', type: 'blob', sha: sha(dig(blob, 'sha')) })
  }
  const createdTree = await api.request('POST', `${root}/trees`, {
    ...(tree ? { base_tree: tree } : {}),
    tree: entries,
  })
  const commit = await api.request('POST', `${root}/commits`, {
    message: `Proofs for PR #${String(number)}`,
    tree: sha(dig(createdTree, 'sha')),
    parents: parent ? [parent] : [],
  })
  const commitSha = sha(dig(commit, 'sha'))
  if (parent) await api.request('PATCH', `${root}/refs/heads/sdlc-proofs`, { sha: commitSha, force: false })
  else await api.request('POST', `${root}/refs`, { ref: 'refs/heads/sdlc-proofs', sha: commitSha })
  return proofs.map(
    proof => `https://github.com/${repo}/blob/${commitSha}/${String(number)}/${encodeURIComponent(proof.name)}`,
  )
}

/**
 * Latest decisive review per reviewer. COMMENTED and PENDING never change a verdict;
 * APPROVED and DISMISSED clear an earlier CHANGES_REQUESTED. API order is chronological.
 */
function changesRequestedBy(reviews: unknown[]): string[] {
  const latest = new Map<string, string>()
  for (const review of reviews) {
    const state = dig(review, 'state')
    if (typeof state !== 'string') throw new GitHubError('Incomplete GitHub review response')
    const login = dig(review, 'user', 'login')
    if (!['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'].includes(state)) continue
    latest.set(typeof login === 'string' ? login : 'unknown', state)
  }
  return [...latest].filter(([, state]) => state === 'CHANGES_REQUESTED').map(([login]) => login)
}

/**
 * A thread is outstanding when unresolved, or resolved without any reply: someone other
 * than the opener commented, or the PR author opened it themselves.
 */
function outstandingThreads(threads: ReviewThread[], author: string): { url: string; reason: string }[] {
  const out: { url: string; reason: string }[] = []
  for (const thread of threads) {
    const comments = thread.comments.nodes
    const url = comments[0]?.url ?? 'unknown'
    if (!thread.isResolved) {
      out.push({ url, reason: 'unresolved' })
      continue
    }
    const opener = comments[0]?.author?.login
    const replied = opener === author || comments.length > 1
    if (!replied) out.push({ url, reason: 'no reply' })
  }
  return out
}

async function shepherd(
  api: GitHubApi,
  repo: { owner: string; name: string; repo: string },
  options: Options,
  clock: { now: () => number; sleep: (ms: number) => Promise<void> },
): Promise<CommandResult> {
  const deadline = clock.now() + options.timeout * 1000
  for (;;) {
    const pr = await api.request('GET', `/repos/${repo.repo}/pulls/${String(options.number)}`)
    const head = sha(dig(pr, 'head', 'sha'))
    if (dig(pr, 'state') !== 'open') return failure('PR is not open', 1, { number: options.number })
    const runs = await api.pages(`/repos/${repo.repo}/commits/${head}/check-runs?filter=latest`, 'check_runs')
    const statuses = await api.pages(`/repos/${repo.repo}/commits/${head}/statuses`)
    const threads = await api.reviewThreads(repo.owner, repo.name, options.number)
    const reviews = await api.reviews(repo.repo, options.number)
    const checks = runs.map((check): Check => {
      const name = dig(check, 'name')
      const status = dig(check, 'status')
      const conclusion = dig(check, 'conclusion')
      if (
        typeof name !== 'string' ||
        typeof status !== 'string' ||
        !['queued', 'in_progress', 'completed', 'waiting', 'requested', 'pending'].includes(status)
      )
        throw new GitHubError('Incomplete GitHub check response')
      return { name, status, conclusion: typeof conclusion === 'string' ? conclusion : null }
    })
    const contexts = new Set<string>()
    for (const entry of statuses) {
      const context = dig(entry, 'context')
      const state = dig(entry, 'state')
      if (
        typeof context !== 'string' ||
        typeof state !== 'string' ||
        !['pending', 'success', 'failure', 'error'].includes(state)
      )
        throw new GitHubError('Incomplete GitHub status response')
      if (contexts.has(context)) continue // API is newest first.
      contexts.add(context)
      checks.push({
        name: context,
        status: state === 'pending' ? 'pending' : 'completed',
        conclusion: state === 'pending' ? null : state,
      })
    }
    const unresolved = threads.filter(thread => !thread.isResolved).length
    const failedChecks = checks
      .filter(
        check =>
          check.status === 'completed' &&
          !(check.conclusion !== null && ['success', 'neutral', 'skipped'].includes(check.conclusion)),
      )
      .map(check => check.name)
    const pendingChecks = checks.filter(check => check.status !== 'completed').map(check => check.name)
    const mergeableState = dig(pr, 'mergeable_state')
    const conflict = dig(pr, 'mergeable') === false || mergeableState === 'dirty'
    const mergeUnknown = !conflict && dig(pr, 'mergeable') !== true
    const login = dig(pr, 'user', 'login')
    const author = typeof login === 'string' ? login : ''
    const unfinishedThreads = outstandingThreads(threads, author)
    const changesRequested = changesRequestedBy(reviews)
    const data = {
      number: options.number,
      head,
      checks,
      unresolvedThreads: unresolved,
      headChanged: false,
      status: 'NOT READY',
      outstanding: {
        failedChecks,
        pendingChecks,
        threads: unfinishedThreads,
        conflict,
        mergeUnknown,
        changesRequested,
      },
    }
    // Recheck head after collecting all APIs; never certify a previous commit.
    const current = await api.request('GET', `/repos/${repo.repo}/pulls/${String(options.number)}`)
    if (dig(current, 'state') !== 'open') return failure('PR is not open', 1, data)
    const changed = sha(dig(current, 'head', 'sha')) !== head
    data.headChanged = changed
    if (!changed) {
      const problems: string[] = []
      if (failedChecks.length) problems.push(`failed checks: ${failedChecks.join(', ')}`)
      if (conflict) problems.push(`merge conflict (${typeof mergeableState === 'string' ? mergeableState : 'dirty'})`)
      if (unfinishedThreads.length)
        problems.push(
          `threads needing reply/resolution: ${unfinishedThreads.map(thread => `${thread.url} (${thread.reason})`).join(', ')}`,
        )
      if (changesRequested.length) problems.push(`changes requested by: ${changesRequested.join(', ')}`)
      if (problems.length) return failure(`PR not ready: ${problems.join('; ')}`, 1, data)
      if (checks.length && !pendingChecks.length && !mergeUnknown) {
        data.status = 'READY'
        return success(data)
      }
    }
    if (clock.now() >= deadline)
      return failure(
        `PR pending at timeout${pendingChecks.length ? `: checks ${pendingChecks.join(', ')}` : ''}${mergeUnknown ? ': mergeability unknown' : ''}`,
        3,
        data,
      )
    await clock.sleep(Math.min(options.interval * 1000, Math.max(0, deadline - clock.now())))
  }
}

/**
 * Test seams keep GitHub fully stubbed and clocks deterministic.
 */
export async function run(
  args: string[],
  ctx: CommandContext,
  dependencies: {
    privacy?: typeof privacyScan
    fetchImpl?: typeof fetch
    readTokenFile?: (path: string, encoding: 'utf8') => Promise<string>
    git?: (args: string[], ctx: CommandContext) => Promise<string>
    now?: () => number
    sleep?: (ms: number) => Promise<void>
  } = {},
): Promise<CommandResult> {
  let opened: { number: number; url: string } | null = null
  try {
    const options = parse(args)
    const runGit = dependencies.git ?? git
    const repo = repository(await runGit(['remote', 'get-url', 'origin'], ctx))
    const api = createGitHub({
      token: await readToken(ctx.env, dependencies.readTokenFile),
      fetchImpl: dependencies.fetchImpl,
    })
    if (options.action === 'open') {
      const branch = await runGit(['symbolic-ref', '--quiet', '--short', 'HEAD'], ctx)
      if (!branch || ['main', 'master', 'sdlc-proofs'].includes(branch))
        throw new UsageError('Open PRs from a non-default feature branch, not detached HEAD')
      const metadata = await api.request('GET', `/repos/${repo.repo}`)
      const defaultBranch = dig(metadata, 'default_branch')
      const base = options.base || defaultBranch
      if (typeof base !== 'string' || !base || base === branch || branch === defaultBranch)
        throw new UsageError('PR needs distinct feature and base branches')
      const title = options.title || (await runGit(['log', '-1', '--format=%s'], ctx))
      if (!title.trim()) throw new UsageError('PR title is required')
      let template: string
      try {
        template = await readFile(resolve(ctx.cwd, '.github/pull_request_template.md'), 'utf8')
      } catch {
        throw new UsageError('Repository .github/pull_request_template.md is required')
      }
      const body = renderBody(template, options.ticket, options.reqs, [])
      const proofs: { name: string; content: Buffer }[] = []
      const names = new Set<string>()
      for (const path of options.proofs) {
        const name = basename(path)
        if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(name) || names.has(name))
          throw new UsageError('Proof filenames must be unique, safe basenames')
        names.add(name)
        const content = await readFile(resolve(ctx.cwd, path))
        if (!content.length || content.length > 20 * 1024 * 1024)
          throw new UsageError('Proof files must contain 1 byte to 20 MiB')
        proofs.push({ name, content })
      }
      // Refuse before anything leaves this machine: push, title, body, proofs.
      const gate = dependencies.privacy ?? privacyScan
      let revs: string[] = ['HEAD']
      try {
        await runGit(['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${base}`], ctx)
        revs = [`origin/${base}..HEAD`]
      } catch {
        /* unknown base: scan all of HEAD */
      }
      await gate(ctx, { title, body, proofs, revs })
      const existing = await api.pages(
        `/repos/${repo.repo}/pulls?state=open&head=${encodeURIComponent(`${repo.owner}:${branch}`)}&base=${encodeURIComponent(base)}`,
      )
      if (existing.length > 1) throw new GitHubError('Multiple matching pull requests')
      await runGit(['push', '--', 'origin', `HEAD:refs/heads/${branch}`], ctx)
      let pr = existing[0]
      if (!pr) {
        try {
          pr = await api.request('POST', `/repos/${repo.repo}/pulls`, { title, head: branch, base, body })
        } catch (error) {
          if (!(error instanceof GitHubError) || error.status !== 422) throw error
          const raced = await api.pages(
            `/repos/${repo.repo}/pulls?state=open&head=${encodeURIComponent(`${repo.owner}:${branch}`)}&base=${encodeURIComponent(base)}`,
          )
          if (raced.length !== 1) throw error
          pr = raced[0]
          existing.push(pr)
        }
      }
      const number = dig(pr, 'number')
      if (typeof number !== 'number' || !Number.isSafeInteger(number) || number <= 0)
        throw new GitHubError('Incomplete GitHub pull request response')
      opened = { number, url: `https://github.com/${repo.repo}/pull/${String(number)}` }
      // Existing PR prose is authoritative; replace only its managed section.
      const prBody = dig(pr, 'body')
      const source = existing.length ? prBody : template
      if (typeof source !== 'string') throw new GitHubError('Incomplete GitHub pull request body')
      const links = await uploadProofs(api, repo.repo, number, proofs)
      const filled = renderBody(source, options.ticket, options.reqs, links)
      if (filled !== prBody) await gate(ctx, { body: filled })
      if (filled !== prBody) await api.request('PATCH', `/repos/${repo.repo}/pulls/${String(number)}`, { body: filled })
      if (!options.wait) return success({ ...opened, proofs: links })
      options.number = number
    }
    return await shepherd(api, repo, options, {
      now: dependencies.now ?? Date.now,
      sleep: dependencies.sleep ?? (ms => new Promise<void>(resolve => setTimeout(resolve, ms))),
    })
  } catch (error) {
    if (error instanceof PrivacyRefusal)
      return failure(error.message, 1, { ...(opened ?? {}), findings: error.findings })
    if (error instanceof PrivacyError) return failure(error.message, 1, opened)
    return failure(
      error instanceof UsageError || error instanceof GitHubError ? error.message : 'PR command failed',
      error instanceof UsageError ? 2 : 1,
      opened,
    )
  }
}
