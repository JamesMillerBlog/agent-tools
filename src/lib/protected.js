// @ts-check
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const exec = promisify(execFile)

/**
 * Glob semantics for .sdlc/protected-paths entries: `**` matches any characters
 * including `/`, `*` any characters except `/`, `?` one character except `/`.
 * Everything else is literal. Whole-path match.
 * @param {string} glob
 * @returns {RegExp}
 */
export function globToRegExp(glob) {
  let source = ''
  for (let i = 0; i < glob.length; i++) {
    const char = glob[i]
    if (char === '*' && glob[i + 1] === '*') {
      i++
      // `dir/**` also covers `dir/` descendants of any depth, never `dir` itself.
      source += '.*'
    } else if (char === '*') source += '[^/]*'
    else if (char === '?') source += '[^/]'
    else source += char.replace(/[.+^${}()|[\]\\@-]/g, '\\$&')
  }
  return new RegExp(`^${source}$`)
}

/**
 * @param {string[]} files repo-relative changed paths
 * @param {string[]} globs protected-paths entries
 * @returns {{file: string, entry: string}[]}
 */
export function matchProtected(files, globs) {
  const compiled = globs.map(entry => ({ entry, pattern: globToRegExp(entry) }))
  const hits = []
  for (const file of files) {
    const hit = compiled.find(({ pattern }) => pattern.test(file))
    if (hit) hits.push({ file, entry: hit.entry })
  }
  return hits
}

/**
 * Read a file as it exists at a commit, never from the PR checkout.
 * @param {string} cwd @param {NodeJS.ProcessEnv} env @param {string} sha @param {string} path
 * @returns {Promise<string>}
 */
export async function readAtCommit(cwd, env, sha, path) {
  const { stdout } = await exec('git', ['-c', `safe.directory=${cwd}`, 'show', `${sha}:${path}`], { cwd, env, maxBuffer: 1024 * 1024 })
  return stdout
}

/**
 * Paths changed between merge-base(base, head) and head. --no-renames lists both
 * sides of a move, so renaming a protected file away is still a protected change.
 * @param {string} cwd @param {NodeJS.ProcessEnv} env @param {string} base @param {string} head
 * @returns {Promise<string[]>}
 */
export async function changedPaths(cwd, env, base, head) {
  const { stdout } = await exec('git', ['-c', `safe.directory=${cwd}`, '-c', 'core.quotepath=off', 'diff', '--no-renames', '--name-only', '-z', `${base}...${head}`, '--'], { cwd, env, maxBuffer: 64 * 1024 * 1024 })
  return stdout.split('\0').filter(Boolean)
}
