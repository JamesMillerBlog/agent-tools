// @ts-check
import { execFileSync } from 'node:child_process'
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createInterface } from 'node:readline/promises'
import { success, failure } from '../lib/json.js'

const root = fileURLToPath(new URL('../../', import.meta.url))
export const paths = ['orca.yaml', '.github/workflows/sdlc.yml', '.github/CODEOWNERS', '.sdlc/protected-paths', '.github/pull_request_template.md', 'scripts/orca/mac-docker-create.sh', 'scripts/orca/mac-docker-destroy.sh']
const templates = ['orca.yaml.tmpl', 'sdlc.yml.tmpl', 'CODEOWNERS.tmpl', 'protected-paths.tmpl', 'pr-template-section.md', 'mac-docker-create.sh.tmpl', 'mac-docker-destroy.sh.tmpl']
// Orca's recipe doctor requires repo-relative executable hooks, so the wrappers need git mode 100755.
const executable = new Set(paths.slice(5))
const marker = '<!-- sdlc:pr v1 -->'

class ApiError extends Error {
  /** @param {number} status @param {string} message */
  constructor(status, message) {
    super(`GitHub API request failed (${status})`)
    this.status = status
    this.plan = /Upgrade to GitHub Pro|upgrade.*plan|make this repository public/i.test(message)
  }
}

/**
 * Normalize only known set-like fields and optional status-check integration IDs.
 * @param {any} value
 * @param {string} [field]
 * @returns {any}
 */
function canonical(value, field = '') {
  if (Array.isArray(value)) {
    const items = value.map(item => canonical(item, field))
    return ['rules', 'bypass_actors', 'include', 'exclude', 'required_status_checks', 'allowed_merge_methods'].includes(field)
      ? items.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))) : items
  }
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value)
    .filter(key => !(field === 'required_status_checks' && key === 'integration_id' && value[key] === null))
    .sort().map(key => [key, canonical(value[key], key)]))
  return value
}
/** @param {Record<string, unknown>} value */
function configuration(value) {
  return canonical(Object.fromEntries(['name', 'target', 'enforcement', 'bypass_actors', 'conditions', 'rules'].map(key => [key, value[key]])))
}

/**
 * Full-file unified hunk, including explicit EOF markers.
 * @param {string} path
 * @param {string | null} before
 * @param {string} after
 * @returns {string}
 */
export function unifiedDiff(path, before, after) {
  if (before === after) return ''
  const lines = text => text === null || text === '' ? [] : text.replace(/\n$/, '').split('\n')
  const old = lines(before)
  const next = lines(after)
  const block = (items, prefix, text) => items.map((line, index) => `${prefix}${line}\n${index === items.length - 1 && !text.endsWith('\n') ? '\\ No newline at end of file\n' : ''}`).join('')
  return `--- ${before === null ? '/dev/null' : `a/${path}`}\n+++ b/${path}\n@@ -${old.length ? 1 : 0},${old.length} +${next.length ? 1 : 0},${next.length} @@\n${block(old, '-', before ?? '')}${block(next, '+', after)}`
}

/**
 * Handler dependencies are injectable so mutation proofs never reach GitHub.
 * @param {string[]} args
 * @param {import('../cli.js').CommandContext} ctx
 * @param {{token?: string, fetch?: typeof globalThis.fetch, confirm?: () => Promise<boolean>}} [dependencies]
 * @returns {Promise<import('../lib/json.js').CommandResult>}
 */
export async function run(args, ctx, dependencies = {}) {
  const flags = new Set(['--dry-run', '--check', '--apply-rules', '--files-pr', '--yes'])
  const options = {}
  const positional = []
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (flags.has(arg)) {
      if (options[arg]) return failure('duplicate option', 2)
      options[arg] = true
    } else if (arg === '--workflow-ref') {
      if (options[arg] || !args[i + 1] || args[i + 1].startsWith('-')) return failure('--workflow-ref requires a 40-character commit SHA', 2)
      options[arg] = args[++i]
    } else if (arg.startsWith('-')) return failure(`unknown option: ${arg}`, 2)
    else positional.push(arg)
  }
  const repo = positional[0]
  if (positional.length !== 1 || !/^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(repo ?? '')) return failure('usage: sdlc setup-repo OWNER/REPO [--dry-run | --check | --files-pr | --apply-rules] [--yes] [--workflow-ref SHA]', 2)
  const modes = [...flags].filter(flag => flag !== '--yes' && options[flag])
  if (modes.length > 1 || (options['--yes'] && !options['--apply-rules'])) return failure('choose one mode; --yes requires --apply-rules', 2)
  const mode = modes[0] ?? '--dry-run'
  if (options['--workflow-ref'] && !/^[a-f0-9]{40}$/.test(options['--workflow-ref'])) return failure('--workflow-ref requires a 40-character commit SHA', 2)
  try {
    if (mode === '--apply-rules' && !options['--yes']) {
      const confirm = dependencies.confirm ?? (async () => {
        if (!process.stdin.isTTY || !process.stdout.isTTY) return false
        const prompt = createInterface({ input: process.stdin, output: process.stderr })
        try { return (await prompt.question(`James: apply agentic-sdlc rules to ${repo}? Type yes: `)) === 'yes' } finally { prompt.close() }
      })
      if (!await confirm()) return failure('rules require interactive confirmation by James or --yes', 2)
    }
    const token = dependencies.token ?? ctx.env.GH_TOKEN ?? ctx.env.GITHUB_TOKEN ?? execFileSync('gh', ['auth', 'token'], { encoding: 'utf8', timeout: 15_000, stdio: ['ignore', 'pipe', 'pipe'] }).trim()
    const fetcher = dependencies.fetch ?? fetch
    const prefix = `/repos/${repo}`
    async function api(path, method = 'GET', body) {
      const response = await fetcher(`https://api.github.com${path}`, {
        method, redirect: 'error', signal: AbortSignal.timeout(30_000), headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json', 'X-GitHub-Api-Version': '2022-11-28' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })
      const value = await response.json()
      if (!response.ok) throw new ApiError(response.status, typeof value.message === 'string' ? value.message : '')
      return value
    }
    async function list(path) {
      const values = []
      for (let page = 1; ; page++) {
        const batch = await api(`${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`)
        if (!Array.isArray(batch)) throw new Error('invalid API list')
        values.push(...batch)
        if (batch.length < 100) return values
      }
    }
    const metadata = await api(prefix)
    if (typeof metadata.default_branch !== 'string' || !metadata.default_branch) throw new Error('invalid default branch')
    const branch = metadata.default_branch
    const desired = JSON.parse(await readFile(join(root, 'rules/agentic-sdlc.ruleset.json'), 'utf8'))
    desired.conditions.ref_name.include = [`refs/heads/${branch}`]

    if (mode === '--apply-rules') {
      const existing = (await list(`${prefix}/rulesets`)).filter(item => item.name === 'agentic-sdlc')
      if (existing.length > 1) throw new Error('ambiguous rulesets')
      const current = existing.length ? await api(`${prefix}/rulesets/${existing[0].id}`) : null
      if (current && JSON.stringify(configuration(current)) === JSON.stringify(configuration(desired))) return success({ repo, mode, message: 'no changes' })
      await api(`${prefix}/rulesets${current ? `/${current.id}` : ''}`, current ? 'PUT' : 'POST', desired)
      return success({ repo, mode, message: current ? 'ruleset updated' : 'ruleset created' })
    }

    const defaultRef = await api(`${prefix}/git/ref/heads/${encodeURIComponent(branch)}`)
    if (typeof defaultRef.object?.sha !== 'string') throw new Error('invalid branch ref')
    /** @type {Record<string, string | null>} */
    const existingFiles = {}
    for (const path of paths) {
      try {
        const content = await api(`${prefix}/contents/${path}?ref=${encodeURIComponent(defaultRef.object.sha)}`)
        if (content.type !== 'file' || content.encoding !== 'base64' || typeof content.content !== 'string') throw new Error('invalid file content')
        existingFiles[path] = Buffer.from(content.content, 'base64').toString('utf8')
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) existingFiles[path] = null
        else throw error
      }
    }
    if (mode === '--check') {
      const items = paths.map(path => ({ item: path, status: existingFiles[path] === null ? 'fail' : 'pass' }))
      const workflow = existingFiles[paths[1]]
      // Deliberately accept only the tiny caller shape emitted by this command.
      const caller = /^name: 'sdlc'\non:\n {2}pull_request:\n {4}types: \[opened, synchronize, reopened, edited\]\npermissions:\n {2}contents: read\n {2}packages: read\njobs:\n {2}sdlc:\n {4}uses: JamesMillerBlog\/agent-tools\/\.github\/workflows\/gate\.yml@[a-f0-9]{40}\n {4}with:\n {6}test-command: '[^'\n]*'\n$/
      items.push({ item: 'workflow only uses agent-tools', status: workflow === null ? 'not applicable (missing workflow)' : caller.test(workflow) ? 'pass' : 'fail' })
      let rules
      let unavailable = false
      /** @type {any[]} */
      let rulesets = []
      try {
        rules = await api(`${prefix}/rules/branches/main`)
        if (!Array.isArray(rules)) throw new Error('invalid rules')
        rulesets = await list(`${prefix}/rulesets`)
        rulesets = await Promise.all(rulesets.filter(item => item.enforcement === 'active').map(item => api(`${prefix}/rulesets/${item.id}`)))
      } catch (error) {
        if (metadata.private === true && error instanceof ApiError && error.status === 403 && error.plan) unavailable = true
        else throw error
      }
      const prs = (rules ?? []).filter(rule => rule.type === 'pull_request').map(rule => rule.parameters)
      /** @type {[string, boolean][]} */
      const checks = [
        ['required check sdlc / gate', (rules ?? []).some(rule => rule.type === 'required_status_checks' && rule.parameters.required_status_checks.some(check => check.context === 'sdlc / gate'))],
        ['approval >=1', prs.some(rule => rule.required_approving_review_count >= 1)],
        ['code-owner review', prs.some(rule => rule.require_code_owner_review === true)],
        ['thread resolution', prs.some(rule => rule.required_review_thread_resolution === true)],
        // Conservatively reject every App bypass: no App identity lookup needed.
        ['worker App not in bypass', rulesets.length > 0 && rulesets.every(set => !(set.bypass_actors ?? []).some(actor => actor.actor_type === 'Integration'))],
      ]
      for (const [item, passed] of checks) items.push({ item, status: unavailable ? 'unavailable (plan)' : passed ? 'pass' : 'fail' })
      const errors = items.filter(item => item.status === 'fail').map(item => `missing: ${item.item}`)
      const data = { repo, mode, files: paths, rules: unavailable ? 'unavailable (plan)' : 'available', items, warnings: unavailable ? ['rules unavailable (plan): private repository requires GitHub Pro'] : [] }
      if (!ctx.json) ctx.stdout(`${items.map(item => `${item.item}: ${item.status}`).join('\n')}\n${data.warnings.map(warning => `warning: ${warning}\n`).join('')}`)
      return errors.length ? failure(errors, 1, data) : success(data)
    }

    let ref = options['--workflow-ref'] ?? ctx.env.SDLC_WORKFLOW_REF
    if (!ref) {
      try { ref = execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim() } catch {
        return failure('cannot resolve workflow pin; pass --workflow-ref SHA or SDLC_WORKFLOW_REF', 2)
      }
      if (mode === '--files-pr') {
        try {
          if (!execFileSync('git', ['-C', root, 'show', `${ref}:.github/workflows/gate.yml`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()) throw new Error('empty workflow')
        } catch { return failure('checkout does not ship gate.yml; pass --workflow-ref with the final agent-tools workflow commit SHA', 2) }
      }
    }
    if (!/^[a-f0-9]{40}$/.test(ref)) return failure('--workflow-ref requires a 40-character commit SHA', 2)
    const files = []
    for (let index = 0; index < paths.length; index++) {
      const path = paths[index]
      let content = (await readFile(join(root, 'templates/repo', templates[index]), 'utf8')).replaceAll('{{WORKFLOW_REF}}', ref).replaceAll('{{OWNER}}', repo.split('/')[0])
      if (path === paths[4] && existingFiles[path] !== null) {
        const previous = existingFiles[path]
        content = previous.includes(marker) ? previous : `${previous}${previous.endsWith('\n') ? '' : '\n'}\n${content}`
      }
      files.push({ path, content, changed: existingFiles[path] !== content })
    }
    const output = join(ctx.cwd, 'out', repo.split('/')[1])
    for (const file of files) {
      const destination = join(output, 'files', file.path)
      await mkdir(dirname(destination), { recursive: true })
      await writeFile(destination, file.content, { mode: executable.has(file.path) ? 0o755 : 0o644 })
      if (executable.has(file.path)) await chmod(destination, 0o755)
    }
    await writeFile(join(output, 'ruleset.json'), `${JSON.stringify(desired, null, 2)}\n`)
    let ownRuleset = null
    let rulesWarning = ''
    try { ownRuleset = (await list(`${prefix}/rulesets`)).find(item => item.name === 'agentic-sdlc') ?? null } catch (error) {
      if (metadata.private === true && error instanceof ApiError && error.status === 403 && error.plan) rulesWarning = 'Rules unavailable (plan); do not run apply calls until GitHub Pro or public visibility is approved.\n'
      else throw error
    }
    const endpoint = `${prefix}/rulesets${ownRuleset ? `/${ownRuleset.id}` : ''}`
    await writeFile(join(output, 'apply-steps.md'), `# Prepared rules change for ${repo}\n\nNothing applied. James must review ruleset.json before running these commands.\n${rulesWarning}\n\`\`\`sh\ngh api '${prefix}/rulesets'\ngh api --method ${ownRuleset ? 'PUT' : 'POST'} '${endpoint}' --input 'out/${repo.split('/')[1]}/ruleset.json'\ngh api '${prefix}/rules/branches/main'\n\`\`\`\n\nOnly agentic-sdlc is managed; never edit standard. Re-render before applying if rulesets changed.\n`)
    const diff = files.map(file => unifiedDiff(file.path, existingFiles[file.path], file.content)).join('')
    const data = { repo, mode, files, output, diff, message: diff ? 'changes prepared' : 'no changes', workflowRef: ref }
    if (mode === '--files-pr') {
      const branchName = 'sdlc/setup'
      const baseRef = defaultRef
      let setupRef = null
      try { setupRef = await api(`${prefix}/git/ref/heads/${branchName}`) } catch (error) { if (!(error instanceof ApiError && error.status === 404)) throw error }
      const pulls = await list(`${prefix}/pulls?state=open&head=${encodeURIComponent(`${repo.split('/')[0]}:${branchName}`)}&base=${encodeURIComponent(branch)}`)
      if (setupRef) {
        const comparison = await api(`${prefix}/compare/${baseRef.object.sha}...${setupRef.object.sha}`)
        if (!['ahead', 'identical'].includes(comparison.status) || (comparison.status !== 'identical' && !Array.isArray(comparison.files)) || (comparison.files ?? []).some(file => !paths.includes(file.filename))) return failure('sdlc/setup diverged or contains unrelated changes; review it manually', 1, data)
        // Never overwrite someone else's branch; exact rendered tree is reusable.
        for (const file of files) {
          const content = await api(`${prefix}/contents/${file.path}?ref=${encodeURIComponent(setupRef.object.sha)}`)
          if (content.encoding !== 'base64' || Buffer.from(content.content, 'base64').toString('utf8') !== file.content) return failure('sdlc/setup already exists with different content; review it manually', 1, data)
        }
      } else if (files.some(file => file.changed)) {
        let parent = baseRef.object.sha
        // Workflow always last commit. Permission refusal propagates; never retry around it.
        for (const group of [files.filter(file => file.changed && file.path !== paths[1]), files.filter(file => file.changed && file.path === paths[1])]) {
          if (!group.length) continue
          const commit = await api(`${prefix}/git/commits/${parent}`)
          const tree = await api(`${prefix}/git/trees`, 'POST', { base_tree: commit.tree.sha, tree: group.map(file => ({ path: file.path, mode: executable.has(file.path) ? '100755' : '100644', type: 'blob', content: file.content })) })
          parent = (await api(`${prefix}/git/commits`, 'POST', { message: group[0].path === paths[1] ? 'feat: add SDLC caller workflow' : 'feat: add SDLC repository setup', tree: tree.sha, parents: [parent] })).sha
        }
        await api(`${prefix}/git/refs`, 'POST', { ref: `refs/heads/${branchName}`, sha: parent })
      } else return success(data)
      const pull = pulls[0] ?? await api(`${prefix}/pulls`, 'POST', { title: 'feat: adopt agentic SDLC', head: branchName, base: branch, body: `SDLC adoption files only. Rules have NOT been applied.\n\n<!-- sdlc:pr v1 -->\nTicket: https://linear.app/jam/issue/JAM-335\nREQs: REQ-SETUP-01, REQ-REPO-02\n\nReview out/${repo.split('/')[1]}/ruleset.json and apply-steps.md before James applies rules.\n\nAdding CODEOWNERS activates code-owner review. James cannot approve his own PRs; those may need admin bypass. Existing AI review, checks, security and preview workflows may run.\n` })
      data.pullRequest = pull.html_url
      data.message = pulls.length ? 'no changes; existing PR' : 'files PR opened; rules not applied'
    }
    if (!ctx.json) ctx.stdout(`${diff || 'no changes\n'}${data.pullRequest ? `${data.pullRequest}\n` : ''}Prepared rules: ${join(output, 'ruleset.json')}\n`)
    return success(data)
  } catch (error) {
    return failure(error instanceof ApiError ? error.message : 'setup-repo failed; check credentials, API responses and local output permissions')
  }
}
