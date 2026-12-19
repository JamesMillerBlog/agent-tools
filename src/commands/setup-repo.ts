import { execFileSync } from 'node:child_process'
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createInterface } from 'node:readline/promises'
import type { CommandContext } from '../cli.ts'
import { asArray, dig, success, failure } from '../lib/json.ts'
import type { CommandResult } from '../lib/json.ts'

const root = fileURLToPath(new URL('../../', import.meta.url))
const workflowPath = '.github/workflows/sdlc.yml'
const prTemplatePath = '.github/pull_request_template.md'
export const paths = [
  'orca.yaml',
  workflowPath,
  '.github/CODEOWNERS',
  '.sdlc/protected-paths',
  prTemplatePath,
  'scripts/orca/mac-docker-create.sh',
  'scripts/orca/mac-docker-destroy.sh',
]
const templates = [
  'orca.yaml.tmpl',
  'sdlc.yml.tmpl',
  'CODEOWNERS.tmpl',
  'protected-paths.tmpl',
  'pr-template-section.md',
  'mac-docker-create.sh.tmpl',
  'mac-docker-destroy.sh.tmpl',
]
// Orca's recipe doctor requires repo-relative executable hooks, so the wrappers need git mode 100755.
const executable = new Set(paths.slice(5))
const marker = '<!-- sdlc:pr v1 -->'

class ApiError extends Error {
  readonly status: number
  readonly plan: boolean
  constructor(status: number, message: string) {
    super(`GitHub API request failed (${String(status)})`)
    this.status = status
    this.plan = /Upgrade to GitHub Pro|upgrade.*plan|make this repository public/i.test(message)
  }
}

/** Normalize only known set-like fields and optional status-check integration IDs. */
function canonical(value: unknown, field = ''): unknown {
  if (Array.isArray(value)) {
    const items = value.map(item => canonical(item, field))
    return ['rules', 'bypass_actors', 'include', 'exclude', 'required_status_checks', 'allowed_merge_methods'].includes(
      field,
    )
      ? items.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
      : items
  }
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.keys(value)
        .filter(
          key => !(field === 'required_status_checks' && key === 'integration_id' && Reflect.get(value, key) === null),
        )
        .sort()
        .map(key => [key, canonical(Reflect.get(value, key), key)]),
    )
  return value
}
function configuration(value: unknown): unknown {
  return canonical(
    Object.fromEntries(
      ['name', 'target', 'enforcement', 'bypass_actors', 'conditions', 'rules'].map(key => [key, dig(value, key)]),
    ),
  )
}

function idOf(item: unknown): string {
  const id = dig(item, 'id')
  if (typeof id !== 'number' && typeof id !== 'string') throw new Error('invalid ruleset id')
  return String(id)
}

function shaOf(ref: unknown): string {
  const sha = dig(ref, 'object', 'sha')
  if (typeof sha !== 'string') throw new Error('invalid branch ref')
  return sha
}

/** Full-file unified hunk, including explicit EOF markers. */
export function unifiedDiff(path: string, before: string | null, after: string): string {
  if (before === after) return ''
  const lines = (text: string | null) => (text === null || text === '' ? [] : text.replace(/\n$/, '').split('\n'))
  const old = lines(before)
  const next = lines(after)
  const block = (items: string[], prefix: string, text: string) =>
    items
      .map(
        (line, index) =>
          `${prefix}${line}\n${index === items.length - 1 && !text.endsWith('\n') ? '\\ No newline at end of file\n' : ''}`,
      )
      .join('')
  return `--- ${before === null ? '/dev/null' : `a/${path}`}\n+++ b/${path}\n@@ -${String(old.length ? 1 : 0)},${String(old.length)} +${String(next.length ? 1 : 0)},${String(next.length)} @@\n${block(old, '-', before ?? '')}${block(next, '+', after)}`
}

/**
 * Handler dependencies are injectable so mutation proofs never reach GitHub.
 */
export async function run(
  args: string[],
  ctx: CommandContext,
  dependencies: { token?: string; fetch?: typeof globalThis.fetch; confirm?: () => Promise<boolean> } = {},
): Promise<CommandResult> {
  const flags = new Set(['--dry-run', '--check', '--apply-rules', '--files-pr', '--yes'])
  const given = new Set<string>()
  let workflowRef: string | undefined
  const positional: string[] = []
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? ''
    if (flags.has(arg)) {
      if (given.has(arg)) return failure('duplicate option', 2)
      given.add(arg)
    } else if (arg === '--workflow-ref') {
      const value = args[i + 1]
      if (workflowRef !== undefined || !value || value.startsWith('-'))
        return failure('--workflow-ref requires a 40-character commit SHA', 2)
      workflowRef = value
      i++
    } else if (arg.startsWith('-')) return failure(`unknown option: ${arg}`, 2)
    else positional.push(arg)
  }
  const repo = positional[0] ?? ''
  if (positional.length !== 1 || !/^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(repo))
    return failure(
      'usage: sdlc setup-repo OWNER/REPO [--dry-run | --check | --files-pr | --apply-rules] [--yes] [--workflow-ref SHA]',
      2,
    )
  const [owner = '', repoName = ''] = repo.split('/')
  const modes = [...flags].filter(flag => flag !== '--yes' && given.has(flag))
  if (modes.length > 1 || (given.has('--yes') && !given.has('--apply-rules')))
    return failure('choose one mode; --yes requires --apply-rules', 2)
  const mode = modes[0] ?? '--dry-run'
  if (workflowRef && !/^[a-f0-9]{40}$/.test(workflowRef))
    return failure('--workflow-ref requires a 40-character commit SHA', 2)
  try {
    if (mode === '--apply-rules' && !given.has('--yes')) {
      const confirm =
        dependencies.confirm ??
        (async () => {
          if (!process.stdin.isTTY || !process.stdout.isTTY) return false
          const prompt = createInterface({ input: process.stdin, output: process.stderr })
          try {
            return (await prompt.question(`James: apply agentic-sdlc rules to ${repo}? Type yes: `)) === 'yes'
          } finally {
            prompt.close()
          }
        })
      if (!(await confirm())) return failure('rules require interactive confirmation by James or --yes', 2)
    }
    const token =
      dependencies.token ??
      ctx.env.GH_TOKEN ??
      ctx.env.GITHUB_TOKEN ??
      execFileSync('gh', ['auth', 'token'], {
        encoding: 'utf8',
        timeout: 15_000,
        stdio: ['ignore', 'pipe', 'pipe'],
      }).trim()
    const fetcher = dependencies.fetch ?? fetch
    const prefix = `/repos/${repo}`
    async function api(path: string, method = 'GET', body?: unknown): Promise<unknown> {
      const response = await fetcher(`https://api.github.com${path}`, {
        method,
        redirect: 'error',
        signal: AbortSignal.timeout(30_000),
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/vnd.github+json',
          'Content-Type': 'application/json',
          'X-GitHub-Api-Version': '2022-11-28',
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })
      const value: unknown = await response.json()
      const message = dig(value, 'message')
      if (!response.ok) throw new ApiError(response.status, typeof message === 'string' ? message : '')
      return value
    }
    async function list(path: string): Promise<unknown[]> {
      const values: unknown[] = []
      for (let page = 1; ; page++) {
        const batch = await api(`${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${String(page)}`)
        if (!Array.isArray(batch)) throw new Error('invalid API list')
        values.push(...asArray(batch))
        if (batch.length < 100) return values
      }
    }
    const metadata = await api(prefix)
    const branch = dig(metadata, 'default_branch')
    if (typeof branch !== 'string' || !branch) throw new Error('invalid default branch')
    const isPrivate = dig(metadata, 'private') === true
    const desired: unknown = JSON.parse(await readFile(join(root, 'rules/agentic-sdlc.ruleset.json'), 'utf8'))
    const refName = dig(desired, 'conditions', 'ref_name')
    if (!refName || typeof refName !== 'object') throw new Error('invalid ruleset template')
    Reflect.set(refName, 'include', [`refs/heads/${branch}`])

    if (mode === '--apply-rules') {
      const existing = (await list(`${prefix}/rulesets`)).filter(item => dig(item, 'name') === 'agentic-sdlc')
      if (existing.length > 1) throw new Error('ambiguous rulesets')
      const current = existing.length ? await api(`${prefix}/rulesets/${idOf(existing[0])}`) : null
      if (current && JSON.stringify(configuration(current)) === JSON.stringify(configuration(desired)))
        return success({ repo, mode, message: 'no changes' })
      await api(`${prefix}/rulesets${current ? `/${idOf(current)}` : ''}`, current ? 'PUT' : 'POST', desired)
      return success({ repo, mode, message: current ? 'ruleset updated' : 'ruleset created' })
    }

    const defaultRef = await api(`${prefix}/git/ref/heads/${encodeURIComponent(branch)}`)
    const baseSha = shaOf(defaultRef)
    const existingFiles: Record<string, string | null> = {}
    for (const path of paths) {
      try {
        const content = await api(`${prefix}/contents/${path}?ref=${encodeURIComponent(baseSha)}`)
        const encoded = dig(content, 'content')
        if (dig(content, 'type') !== 'file' || dig(content, 'encoding') !== 'base64' || typeof encoded !== 'string')
          throw new Error('invalid file content')
        existingFiles[path] = Buffer.from(encoded, 'base64').toString('utf8')
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) existingFiles[path] = null
        else throw error
      }
    }
    if (mode === '--check') {
      const items = paths.map(path => ({ item: path, status: existingFiles[path] === null ? 'fail' : 'pass' }))
      const workflow = existingFiles[workflowPath]
      // Deliberately accept only the tiny caller shape emitted by this command.
      const caller =
        /^name: 'sdlc'\non:\n {2}pull_request:\n {4}types: \[opened, synchronize, reopened, edited\]\npermissions:\n {2}contents: read\n {2}packages: read\njobs:\n {2}sdlc:\n {4}uses: JamesMillerBlog\/agent-tools\/\.github\/workflows\/gate\.yml@[a-f0-9]{40}\n {4}with:\n {6}test-command: '[^'\n]*'\n$/
      items.push({
        item: 'workflow only uses agent-tools',
        status:
          workflow === null || workflow === undefined
            ? 'not applicable (missing workflow)'
            : caller.test(workflow)
              ? 'pass'
              : 'fail',
      })
      let rules: unknown[] | undefined
      let unavailable = false
      let rulesets: unknown[] = []
      try {
        const loaded = await api(`${prefix}/rules/branches/main`)
        if (!Array.isArray(loaded)) throw new Error('invalid rules')
        rules = loaded
        rulesets = await list(`${prefix}/rulesets`)
        rulesets = await Promise.all(
          rulesets
            .filter(item => dig(item, 'enforcement') === 'active')
            .map(item => api(`${prefix}/rulesets/${idOf(item)}`)),
        )
      } catch (error) {
        if (isPrivate && error instanceof ApiError && error.status === 403 && error.plan) unavailable = true
        else throw error
      }
      const prs = (rules ?? [])
        .filter(rule => dig(rule, 'type') === 'pull_request')
        .map(rule => dig(rule, 'parameters'))
      const approvals = (rule: unknown) => {
        const count = dig(rule, 'required_approving_review_count')
        return typeof count === 'number' && count >= 1
      }
      const checks: [string, boolean][] = [
        [
          'required check sdlc / gate',
          (rules ?? []).some(
            rule =>
              dig(rule, 'type') === 'required_status_checks' &&
              asArray(dig(rule, 'parameters', 'required_status_checks')).some(
                check => dig(check, 'context') === 'sdlc / gate',
              ),
          ),
        ],
        ['approval >=1', prs.some(approvals)],
        ['code-owner review', prs.some(rule => dig(rule, 'require_code_owner_review') === true)],
        ['thread resolution', prs.some(rule => dig(rule, 'required_review_thread_resolution') === true)],
        // Conservatively reject every App bypass: no App identity lookup needed.
        [
          'worker App not in bypass',
          rulesets.length > 0 &&
            rulesets.every(
              set => !asArray(dig(set, 'bypass_actors')).some(actor => dig(actor, 'actor_type') === 'Integration'),
            ),
        ],
      ]
      for (const [item, passed] of checks)
        items.push({ item, status: unavailable ? 'unavailable (plan)' : passed ? 'pass' : 'fail' })
      const errors = items.filter(item => item.status === 'fail').map(item => `missing: ${item.item}`)
      const data = {
        repo,
        mode,
        files: paths,
        rules: unavailable ? 'unavailable (plan)' : 'available',
        items,
        warnings: unavailable ? ['rules unavailable (plan): private repository requires GitHub Pro'] : [],
      }
      if (!ctx.json)
        ctx.stdout(
          `${items.map(item => `${item.item}: ${item.status}`).join('\n')}\n${data.warnings.map(warning => `warning: ${warning}\n`).join('')}`,
        )
      return errors.length ? failure(errors, 1, data) : success(data)
    }

    let ref = workflowRef ?? ctx.env.SDLC_WORKFLOW_REF
    if (!ref) {
      try {
        ref = execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        }).trim()
      } catch {
        return failure('cannot resolve workflow pin; pass --workflow-ref SHA or SDLC_WORKFLOW_REF', 2)
      }
      if (mode === '--files-pr') {
        try {
          if (
            !execFileSync('git', ['-C', root, 'show', `${ref}:.github/workflows/gate.yml`], {
              encoding: 'utf8',
              stdio: ['ignore', 'pipe', 'pipe'],
            }).trim()
          )
            throw new Error('empty workflow')
        } catch {
          return failure(
            'checkout does not ship gate.yml; pass --workflow-ref with the final agent-tools workflow commit SHA',
            2,
          )
        }
      }
    }
    if (!/^[a-f0-9]{40}$/.test(ref)) return failure('--workflow-ref requires a 40-character commit SHA', 2)
    const files: { path: string; content: string; changed: boolean }[] = []
    for (const [index, path] of paths.entries()) {
      const template = templates[index]
      if (template === undefined) throw new Error('setup manifest mismatch')
      let content = (await readFile(join(root, 'templates/repo', template), 'utf8'))
        .replaceAll('{{WORKFLOW_REF}}', ref)
        .replaceAll('{{OWNER}}', owner)
      const previous = existingFiles[path]
      if (path === prTemplatePath && typeof previous === 'string') {
        content = previous.includes(marker) ? previous : `${previous}${previous.endsWith('\n') ? '' : '\n'}\n${content}`
      }
      files.push({ path, content, changed: existingFiles[path] !== content })
    }
    const output = join(ctx.cwd, 'out', repoName)
    for (const file of files) {
      const destination = join(output, 'files', file.path)
      await mkdir(dirname(destination), { recursive: true })
      await writeFile(destination, file.content, { mode: executable.has(file.path) ? 0o755 : 0o644 })
      if (executable.has(file.path)) await chmod(destination, 0o755)
    }
    await writeFile(join(output, 'ruleset.json'), `${JSON.stringify(desired, null, 2)}\n`)
    let ownRuleset: unknown = null
    let rulesWarning = ''
    try {
      ownRuleset = (await list(`${prefix}/rulesets`)).find(item => dig(item, 'name') === 'agentic-sdlc') ?? null
    } catch (error) {
      if (isPrivate && error instanceof ApiError && error.status === 403 && error.plan)
        rulesWarning =
          'Rules unavailable (plan); do not run apply calls until GitHub Pro or public visibility is approved.\n'
      else throw error
    }
    const endpoint = `${prefix}/rulesets${ownRuleset ? `/${idOf(ownRuleset)}` : ''}`
    await writeFile(
      join(output, 'apply-steps.md'),
      `# Prepared rules change for ${repo}\n\nNothing applied. James must review ruleset.json before running these commands.\n${rulesWarning}\n\`\`\`sh\ngh api '${prefix}/rulesets'\ngh api --method ${ownRuleset ? 'PUT' : 'POST'} '${endpoint}' --input 'out/${repoName}/ruleset.json'\ngh api '${prefix}/rules/branches/main'\n\`\`\`\n\nOnly agentic-sdlc is managed; never edit standard. Re-render before applying if rulesets changed.\n`,
    )
    const diff = files.map(file => unifiedDiff(file.path, existingFiles[file.path] ?? null, file.content)).join('')
    const data: {
      repo: string
      mode: string
      files: typeof files
      output: string
      diff: string
      message: string
      workflowRef: string
      pullRequest?: string
    } = { repo, mode, files, output, diff, message: diff ? 'changes prepared' : 'no changes', workflowRef: ref }
    if (mode === '--files-pr') {
      const branchName = 'sdlc/setup'
      let setupRef: unknown = null
      try {
        setupRef = await api(`${prefix}/git/ref/heads/${branchName}`)
      } catch (error) {
        if (!(error instanceof ApiError && error.status === 404)) throw error
      }
      const pulls = await list(
        `${prefix}/pulls?state=open&head=${encodeURIComponent(`${owner}:${branchName}`)}&base=${encodeURIComponent(branch)}`,
      )
      if (setupRef) {
        const setupSha = shaOf(setupRef)
        const comparison = await api(`${prefix}/compare/${baseSha}...${setupSha}`)
        const status = dig(comparison, 'status')
        const changedFiles = dig(comparison, 'files')
        if (
          (status !== 'ahead' && status !== 'identical') ||
          (status !== 'identical' && !Array.isArray(changedFiles)) ||
          asArray(changedFiles).some(file => {
            const name = dig(file, 'filename')
            return typeof name !== 'string' || !paths.includes(name)
          })
        )
          return failure('sdlc/setup diverged or contains unrelated changes; review it manually', 1, data)
        // Never overwrite someone else's branch; exact rendered tree is reusable.
        for (const file of files) {
          const content = await api(`${prefix}/contents/${file.path}?ref=${encodeURIComponent(setupSha)}`)
          const encoded = dig(content, 'content')
          if (
            dig(content, 'encoding') !== 'base64' ||
            typeof encoded !== 'string' ||
            Buffer.from(encoded, 'base64').toString('utf8') !== file.content
          )
            return failure('sdlc/setup already exists with different content; review it manually', 1, data)
        }
      } else if (files.some(file => file.changed)) {
        let parent = baseSha
        // Workflow always last commit. Permission refusal propagates; never retry around it.
        for (const group of [
          files.filter(file => file.changed && file.path !== workflowPath),
          files.filter(file => file.changed && file.path === workflowPath),
        ]) {
          if (!group.length) continue
          const commit = await api(`${prefix}/git/commits/${parent}`)
          const tree = await api(`${prefix}/git/trees`, 'POST', {
            base_tree: dig(commit, 'tree', 'sha'),
            tree: group.map(file => ({
              path: file.path,
              mode: executable.has(file.path) ? '100755' : '100644',
              type: 'blob',
              content: file.content,
            })),
          })
          const created = await api(`${prefix}/git/commits`, 'POST', {
            message:
              group[0]?.path === workflowPath ? 'feat: add SDLC caller workflow' : 'feat: add SDLC repository setup',
            tree: dig(tree, 'sha'),
            parents: [parent],
          })
          const createdSha = dig(created, 'sha')
          if (typeof createdSha !== 'string') throw new Error('invalid commit')
          parent = createdSha
        }
        await api(`${prefix}/git/refs`, 'POST', { ref: `refs/heads/${branchName}`, sha: parent })
      } else return success(data)
      const pull =
        pulls[0] ??
        (await api(`${prefix}/pulls`, 'POST', {
          title: 'feat: adopt agentic SDLC',
          head: branchName,
          base: branch,
          body: `SDLC adoption files only. Rules have NOT been applied.\n\n<!-- sdlc:pr v1 -->\nTicket: https://linear.app/jam/issue/JAM-335\nREQs: REQ-SETUP-01, REQ-REPO-02\n\nReview out/${repoName}/ruleset.json and apply-steps.md before James applies rules.\n\nAdding CODEOWNERS activates code-owner review. James cannot approve his own PRs; those may need admin bypass. Existing AI review, checks, security and preview workflows may run.\n`,
        }))
      const pullUrl = dig(pull, 'html_url')
      if (typeof pullUrl === 'string') data.pullRequest = pullUrl
      data.message = pulls.length ? 'no changes; existing PR' : 'files PR opened; rules not applied'
    }
    if (!ctx.json)
      ctx.stdout(
        `${diff || 'no changes\n'}${data.pullRequest ? `${data.pullRequest}\n` : ''}Prepared rules: ${join(output, 'ruleset.json')}\n`,
      )
    return success(data)
  } catch (error) {
    return failure(
      error instanceof ApiError
        ? error.message
        : 'setup-repo failed; check credentials, API responses and local output permissions',
    )
  }
}
