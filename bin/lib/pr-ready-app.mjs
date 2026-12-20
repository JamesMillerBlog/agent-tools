import { realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createGitHub, readToken } from '../../src/lib/github.js'

// Fixed read-only query. No caller-supplied query, method, URL or token argument.
const QUERY = `query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){pullRequest(number:$number){
 number state mergeable headRefOid baseRefName
 commits(last:1){nodes{commit{statusCheckRollup{contexts(first:100){nodes{__typename
 ... on CheckRun{name status conclusion} ... on StatusContext{context state}} pageInfo{hasNextPage}}}}}}
 reviews(last:100){nodes{author{login} state commit{oid}}}
 comments(last:100){nodes{author{login} body}}
}}}`
const rabbit = login => /^coderabbitai(\[bot\])?$/.test(login ?? '')
const ignored = name => /^(CodeRabbit|Mergify)/i.test(name)
const validRepo = repo => /^[\w.-]+\/[\w.-]+$/.test(repo)
function requireValue(value) { if (!value) throw new Error('Incomplete readiness response') }

export async function readiness(api, repo, number) {
  if (!validRepo(repo) || !Number.isSafeInteger(number) || number < 1) throw new Error('Invalid readiness arguments')
  const [owner, name] = repo.split('/')
  const raw = await api.request('POST', '/graphql', { query: QUERY, variables: { owner, name, number } })
  const pr = raw?.data?.repository?.pullRequest
  requireValue(!raw?.errors?.length && pr && /^[a-f0-9]{40}$/.test(pr.headRefOid) && typeof pr.baseRefName === 'string')
  const connection = pr.commits?.nodes?.[0]?.commit?.statusCheckRollup?.contexts
  requireValue(connection && Array.isArray(connection.nodes) && connection.pageInfo?.hasNextPage === false)
  requireValue(Array.isArray(pr.reviews?.nodes) && Array.isArray(pr.comments?.nodes))
  const threads = await api.reviewThreads(owner, name, number) // Existing client paginates all threads.
  const rules = await api.request('GET', `/repos/${repo}/rules/branches/${encodeURIComponent(pr.baseRefName)}`)
  requireValue(Array.isArray(rules))
  const required = new Set()
  for (const rule of rules) {
    if (rule?.type !== 'required_status_checks') continue
    requireValue(Array.isArray(rule.parameters?.required_status_checks))
    for (const check of rule.parameters.required_status_checks) {
      requireValue(typeof check?.context === 'string')
      if (!ignored(check.context)) required.add(check.context)
    }
  }
  const checks = []
  for (const check of connection.nodes) {
    const name = check.__typename === 'CheckRun' ? check.name : check.__typename === 'StatusContext' ? check.context : null
    requireValue(typeof name === 'string')
    if (ignored(name) || (required.size && !required.has(name))) continue
    const status = check.__typename === 'CheckRun'
      ? check.status !== 'COMPLETED' ? 'pending' : ['SUCCESS', 'SKIPPED', 'NEUTRAL'].includes(check.conclusion) ? 'pass' : 'fail'
      : check.state === 'SUCCESS' ? 'pass' : ['PENDING', 'EXPECTED'].includes(check.state) ? 'pending' : 'fail'
    checks.push({ name, status })
  }
  const reasons = []
  if (pr.state !== 'OPEN') reasons.push('PR is not open')
  for (const name of required) if (!checks.some(check => check.name === name)) reasons.push(`required check missing: ${name}`)
  for (const check of checks) if (check.status !== 'pass') reasons.push(`check ${check.status === 'fail' ? 'failed' : 'pending'}: ${check.name}`)
  if (!checks.length) reasons.push('no checks reported')
  const unresolved = threads.filter(thread => !thread.isResolved).length
  if (unresolved) reasons.push(`${unresolved} unresolved review thread(s)`)
  if (pr.mergeable === 'CONFLICTING') reasons.push('merge conflict')
  else if (pr.mergeable !== 'MERGEABLE') reasons.push(`mergeability not known yet (${pr.mergeable})`)
  const review = pr.reviews.nodes.filter(review => rabbit(review.author?.login) && review.commit?.oid === pr.headRefOid && !['PENDING', 'DISMISSED'].includes(review.state)).at(-1)
  const reply = pr.comments.nodes.filter(comment => rabbit(comment.author?.login)).at(-1)
  const requested = pr.comments.nodes.some(comment => !rabbit(comment.author?.login) && /^\s*@coderabbitai\s+(full\s+)?review/i.test(comment.body ?? ''))
  const note = review ? review.state === 'CHANGES_REQUESTED' ? 'CodeRabbit reviewed head and requested changes' : 'CodeRabbit reviewed current head'
    : reply && /Review limit reached|rate limited by coderabbit\.ai/.test(reply.body ?? '') ? 'CodeRabbit rate-limited; not waiting'
      : requested ? 'CodeRabbit review requested, not reviewed head; not waiting' : 'CodeRabbit not requested on head; not waiting'
  const current = await api.request('GET', `/repos/${repo}/pulls/${number}`)
  if (current?.head?.sha !== pr.headRefOid || (current?.state === 'open') !== (pr.state === 'OPEN')) reasons.push('PR changed during readiness read')
  return { ready: reasons.length === 0, reasons, notes: [note] }
}

export async function main(args, dependencies = {}) {
  try {
    const [repo, text, ...extra] = args
    if (extra.length || !validRepo(repo ?? '') || !/^[1-9]\d*$/.test(text ?? '') || !Number.isSafeInteger(Number(text))) return 2
    const api = dependencies.api ?? createGitHub({ token: await readToken(process.env) })
    const result = await readiness(api, repo, Number(text))
    ;(dependencies.stdout ?? console.log)(JSON.stringify(result))
    return result.ready ? 0 : 1
  } catch {
    // Never echo raw API responses or credential failures.
    ;(dependencies.stderr ?? console.error)('pr-ready: cannot read app readiness state')
    return 2
  }
}
if (process.argv[1] && realpathSync.native(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main(process.argv.slice(2))
