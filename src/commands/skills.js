// @ts-check
import { lstat, mkdir, readFile, readlink, rename, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { failure, success } from '../lib/json.js'

const REGISTRY = '.agent-tools-links'
const BACKUP_DIR = '.pre-link-backup'
const NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/
const USAGE = 'Usage: sdlc skills link [--check | --repair] [--adopt] [--agent <id>] [--root <checkout>]'

/**
 * Parse the restricted manifest subset (no YAML dependency): comments, `agents:`,
 * then one `  id: {dir: <path>, skills: [a/b, c/d]}` line per agent.
 * @param {string} text
 * `$ORCA_HOME` at the start of a dir expands to orcaHome (default <home>/.orca).
 * @param {string} home
 * @param {string} [orcaHome]
 * @returns {{id: string, dir: string, skills: string[]}[]}
 */
export function parseManifest(text, home, orcaHome = join(home, '.orca')) {
  /** @type {{id: string, dir: string, skills: string[]}[]} */
  const agents = []
  let inAgents = false
  for (const [index, raw] of text.split('\n').entries()) {
    const line = raw.replace(/\s+#.*$/, '').trimEnd()
    if (!line.trim() || line.trim().startsWith('#')) continue
    if (line === 'agents:') { inAgents = true; continue }
    const entry = /^  ([a-z0-9][a-z0-9-]*): \{dir: ([^,{}]+), skills: \[([^\]]*)\]\}$/.exec(line)
    if (!inAgents || !entry) throw new Error(`manifest line ${index + 1} is not understood`)
    const dir = entry[2].trim()
    const expanded = dir.startsWith('$ORCA_HOME/') ? join(orcaHome, dir.slice(11)) : dir === '~' ? home : dir.startsWith('~/') ? join(home, dir.slice(2)) : dir
    if (!expanded.startsWith('/')) throw new Error(`manifest line ${index + 1}: dir must be absolute or start with ~/ or $ORCA_HOME/`)
    const skills = entry[3].split(',').map(item => item.trim()).filter(Boolean)
    for (const skill of skills) {
      if (!/^[a-z0-9-]+(\/[a-z0-9-]+)+$/.test(skill)) throw new Error(`manifest line ${index + 1}: bad skill path ${skill}`)
    }
    const names = skills.map(skill => basename(skill))
    if (new Set(names).size !== names.length) throw new Error(`manifest line ${index + 1}: duplicate skill name for ${entry[1]}`)
    if (agents.some(agent => agent.id === entry[1])) throw new Error(`manifest line ${index + 1}: duplicate agent ${entry[1]}`)
    agents.push({ id: entry[1], dir: expanded, skills })
  }
  if (!agents.length) throw new Error('manifest has no agents')
  return agents
}

/** @param {string} text @returns {string | null} problem */
export function checkFrontmatter(text) {
  const match = /^---\n([^]*?)\n---\n/.exec(text)
  if (!match) return 'SKILL.md has no frontmatter'
  /** @type {Record<string, string>} */
  const fields = {}
  for (const line of match[1].split('\n')) {
    const entry = /^([a-z]+):\s*(.*)$/.exec(line)
    if (entry) fields[entry[1]] = entry[2].replace(/^(['"])(.*)\1$/, '$2').trim()
  }
  if (!fields.name || !NAME.test(fields.name)) return 'frontmatter name missing or not lowercase-hyphen'
  if (!fields.description) return 'frontmatter description missing'
  return null
}

/** @param {string} path */
async function lstatOrNull(path) {
  try { return await lstat(path) } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === 'ENOENT') return null
    throw error
  }
}

/** @param {string} path */
async function readRegistry(path) {
  try { return (await readFile(path, 'utf8')).split('\n').map(line => line.trim()).filter(Boolean) } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === 'ENOENT') return []
    throw error
  }
}

/** @param {string[]} args */
function parseArgs(args) {
  const options = { mode: 'link', adopt: false, agent: '', root: '' }
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === '--check') options.mode = options.mode === 'link' ? 'check' : 'bad'
    else if (arg === '--repair') options.mode = options.mode === 'link' ? 'repair' : 'bad'
    else if (arg === '--adopt') options.adopt = true
    else if ((arg === '--agent' || arg === '--root') && args[i + 1] && !args[i + 1].startsWith('-')) {
      options[arg === '--agent' ? 'agent' : 'root'] = args[++i]
    } else return null
  }
  return options.mode === 'bad' || (options.mode === 'check' && options.adopt) ? null : options
}

/**
 * sdlc skills link: make per-agent symlinks from skills/manifest.yaml.
 * Only entries recorded in <dir>/.agent-tools-links are ever replaced or removed;
 * Orca links and hand-made skills are never touched.
 * @param {string[]} args
 * @param {import('../cli.js').CommandContext} context
 */
export async function run(args, context) {
  if (args[0] !== 'link') return failure(USAGE, 2)
  const options = parseArgs(args.slice(1))
  if (!options) return failure(USAGE, 2)
  const home = context.env.HOME || homedir()
  const root = resolve(options.root || fileURLToPath(new URL('../../', import.meta.url)))
  const skillsRoot = join(root, 'skills')

  let agents
  try { agents = parseManifest(await readFile(join(skillsRoot, 'manifest.yaml'), 'utf8'), home, context.env.ORCA_HOME) } catch (error) {
    return failure(`manifest: ${error instanceof Error ? error.message : 'unreadable'}`, 1)
  }
  if (options.agent && !agents.some(agent => agent.id === options.agent)) return failure('unknown agent id', 2)
  agents = agents.filter(agent => !options.agent || agent.id === options.agent)

  /** @type {string[]} */ const problems = []
  /** @type {string[]} */ const actions = []
  /** @param {string} id @param {string} message */
  const problem = (id, message) => problems.push(`${id}: ${message}`)
  const apply = options.mode !== 'check'

  // Validate every target first, so a bad skill never gets linked anywhere.
  /** @type {Map<string, string | null>} */ const valid = new Map()
  for (const skill of new Set(agents.flatMap(agent => agent.skills))) {
    let bad = null
    try {
      const info = await stat(join(skillsRoot, skill))
      if (!info.isDirectory()) bad = 'not a directory'
      else bad = checkFrontmatter(await readFile(join(skillsRoot, skill, 'SKILL.md'), 'utf8'))
      if (!bad && NAME.test(basename(skill)) === false) bad = 'folder name not lowercase-hyphen'
    } catch { bad = 'missing or no SKILL.md' }
    valid.set(skill, bad)
  }

  for (const agent of agents) {
    const registryPath = join(agent.dir, REGISTRY)
    const registry = await readRegistry(registryPath)
    const wanted = new Map(agent.skills.map(skill => [basename(skill), skill]))
    const owned = new Set(registry)
    let registryChanged = false

    for (const [name, skill] of wanted) {
      const id = `${agent.id}/${name}`
      const bad = valid.get(skill)
      if (bad) { problem(id, `${skill}: ${bad}`); continue }
      const target = join(skillsRoot, skill)
      const destination = join(agent.dir, name)
      const info = await lstatOrNull(destination)
      let state = 'missing'
      if (info?.isSymbolicLink()) {
        const current = resolve(dirname(destination), await readlink(destination))
        if (current === target) {
          try { await stat(destination); state = 'ok' } catch { state = 'dangling' }
        } else state = owned.has(name) ? 'replaced' : 'foreign'
      } else if (info) state = 'real'
      if (state === 'ok') {
        if (!owned.has(name) && apply) { owned.add(name); registryChanged = true }
        continue
      }
      if (state === 'foreign') { problem(id, 'a different symlink exists; not ours, left alone'); continue }
      if (options.mode === 'check') { problem(id, state === 'real' ? 'real directory present; run link --adopt' : state); continue }
      if (state === 'real') {
        if (!(options.mode === 'link' && options.adopt)) { problem(id, 'real directory present; run link --adopt to back it up and replace'); continue }
        const backupDir = join(agent.dir, BACKUP_DIR)
        const backup = join(backupDir, `${name}-${new Date().toISOString().replace(/[:.]/g, '-')}`)
        await mkdir(backupDir, { recursive: true })
        await rename(destination, backup)
        actions.push(`${id}: backed up to ${backup}`)
      } else if (state === 'dangling' || state === 'replaced') {
        if (options.mode === 'link' && state === 'replaced') { problem(id, 'link replaced; run link --repair'); continue }
        await rm(destination)
      }
      await mkdir(agent.dir, { recursive: true })
      await symlink(target, destination)
      owned.add(name)
      registryChanged = true
      actions.push(`${id}: linked`)
    }

    for (const name of registry) {
      if (wanted.has(name)) continue
      const id = `${agent.id}/${name}`
      if (options.mode === 'check') { problem(id, 'stale (in registry, not in manifest)'); continue }
      if (options.mode === 'link') { continue }
      const destination = join(agent.dir, name)
      const info = await lstatOrNull(destination)
      if (info?.isSymbolicLink()) {
        const current = resolve(dirname(destination), await readlink(destination))
        if (current.startsWith(`${skillsRoot}/`)) { await rm(destination); actions.push(`${id}: stale link removed`) }
      }
      owned.delete(name)
      registryChanged = true
    }

    if (registryChanged && apply) {
      const names = [...owned].sort()
      await mkdir(agent.dir, { recursive: true })
      if (names.length) await writeFile(registryPath, `${names.join('\n')}\n`)
      else await rm(registryPath, { force: true })
    }
  }

  const data = { mode: options.mode, root, agents: agents.map(agent => agent.id), actions, problems }
  return problems.length ? failure(problems, 1, data) : success(data)
}
