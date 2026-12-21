#!/usr/bin/env node
// CP6 / JAM-356: script-only detector for agents running on host/local in
// repo child workspaces. No model call, no network: the only subprocess is the
// local `orca` CLI.
//
// Classification:
//   - environment named `sdlc-computer` or any environment whose name starts
//     with `sdlc-` (a paired container computer)  -> allowed
//   - git (repo) child workspace on any other environment (host/local) with a
//     live agent                                       -> violation
//   - folder workspaces (bot home folders, scratch folders)
//     and repo main worktrees are never violations
//
// Exit codes: 0 no violations (no output), 10 violations (JSON on stdout),
// 2 tool error (fail closed, never silently pass). It never messages anyone;
// the caller (an Orca automation) tells Patricia.

import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const ORCA = 'orca';
const EXIT_OK = 0;
const EXIT_VIOLATIONS = 10;
const EXIT_TOOL_ERROR = 2;

/** @param {string[]} args @returns {Promise<{code: number, stdout: string, stderr: string}>} */
async function defaultRunner(args) {
  return new Promise(resolve => {
    const child = spawn(ORCA, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('error', err => resolve({ code: EXIT_TOOL_ERROR, stdout, stderr: `${stderr}${ORCA} ${args[0]}: ${err.message}` }));
    child.on('close', code => resolve({ code: code ?? EXIT_TOOL_ERROR, stdout, stderr }));
  });
}

/** An environment is a paired sdlc container computer when its name (or, if
 * unnamed, its id) is `sdlc-computer` or starts with `sdlc-`.
 * @param {{id?: string, name?: string}} environment @param {string} [hostId] */
function isSdlcEnvironment(environment, hostId) {
  const name = environment?.name || environment?.id || hostId || 'local';
  return name === 'sdlc-computer' || name.startsWith('sdlc-');
}

/** A repo child workspace: a git workspace with a repo that is not the
 * project's main worktree. Folder workspaces (bot homes, scratch folders) and
 * main worktrees are not child workspaces.
 * @param {any} w */
function isRepoChildWorkspace(w) {
  return w.workspaceKind === 'git' && !!w.repo && !w.isMainWorktree;
}

/** @param {string} path @param {string[]} allow */
function isAllowed(path, allow) {
  return allow.some(entry => entry && (path === entry || path.includes(entry)));
}

/** Find the dispatch id for a terminal address (or workspace id) among the
 * orchestration workers.
 * @param {string} address @param {string} workspaceId @param {any[]} workers */
function dispatchIdFor(address, workspaceId, workers) {
  const byTerminal = workers.find(w => w.terminal === address);
  if (byTerminal) return byTerminal.dispatchId ?? null;
  const byWorkspace = workers.find(w => w.workspace === workspaceId);
  return byWorkspace?.dispatchId ?? null;
}

/**
 * Run the CP6 detector. `runner` is injectable for tests; the default shells
 * out to the real `orca` CLI. Returns the process exit code and output.
 * @param {{runner?: (args: string[]) => Promise<{code: number, stdout: string, stderr: string}>, enforce?: boolean, allow?: string[], ignoreDone?: boolean}} [options]
 * @returns {Promise<{code: number, stdout: string, stderr: string, ignoredDone?: number}>}
 */
export async function cp6Detect({ runner = defaultRunner, enforce = false, allow = [], ignoreDone = false } = {}) {
  let ps;
  try {
    ps = await runner(['worktree', 'ps', '--json']);
  } catch (err) {
    return { code: EXIT_TOOL_ERROR, stdout: '', stderr: `cp6: worktree ps failed to run: ${err.message}\n` };
  }
  if (ps.code !== 0) return { code: EXIT_TOOL_ERROR, stdout: '', stderr: `cp6: worktree ps exited ${ps.code}\n` };
  let worktrees;
  try {
    const parsed = JSON.parse(ps.stdout);
    worktrees = parsed?.result?.worktrees;
    if (!Array.isArray(worktrees)) throw new Error('result.worktrees is not an array');
  } catch {
    return { code: EXIT_TOOL_ERROR, stdout: '', stderr: 'cp6: worktree ps emitted unparsable JSON\n' };
  }

  let workerList;
  try {
    workerList = await runner(['orchestration', 'worker-list', '--json']);
  } catch (err) {
    return { code: EXIT_TOOL_ERROR, stdout: '', stderr: `cp6: worker-list failed to run: ${err.message}\n` };
  }
  if (workerList.code !== 0) return { code: EXIT_TOOL_ERROR, stdout: '', stderr: `cp6: worker-list exited ${workerList.code}\n` };
  let workers;
  try {
    const parsed = JSON.parse(workerList.stdout);
    workers = parsed?.result?.workers;
    if (!Array.isArray(workers)) throw new Error('result.workers is not an array');
  } catch {
    return { code: EXIT_TOOL_ERROR, stdout: '', stderr: 'cp6: worker-list emitted unparsable JSON\n' };
  }

  const violations = [];
  let ignoredDone = 0;
  for (const w of worktrees) {
    if (!w || typeof w.path !== 'string') continue;
    if (!isRepoChildWorkspace(w)) continue;
    if (isSdlcEnvironment(w.environment, w.hostId)) continue;
    if (isAllowed(w.path, allow)) continue;
    for (const a of w.agents ?? []) {
      if (!a || typeof a.address !== 'string') continue;
      // Skip only the exact terminal state, before dispatch lookup or enforcement.
      if (ignoreDone && a.state === 'done') {
        ignoredDone++;
        continue;
      }
      const dispatchId = dispatchIdFor(a.address, w.worktreeId, workers);
      let stop = 'dry-run';
      if (enforce) {
        if (!dispatchId) stop = 'no-dispatch-id';
        else {
          try {
            const stopped = await runner(['orchestration', 'worker-stop', '--dispatch', dispatchId, '--json']);
            stop = stopped.code === 0 ? 'stopped' : 'stop-failed';
          } catch {
            stop = 'stop-failed';
          }
        }
      }
      violations.push({ workspace: w.path, repo: w.repo ?? null, agent: a.address, agentType: a.agentType ?? null, state: a.state ?? null, dispatchId, stop });
    }
  }

  const ignored = ignoreDone ? { ignoredDone } : {};
  if (!violations.length) return { code: EXIT_OK, stdout: '', stderr: '', ...ignored };
  const lines = violations.map(v =>
    `VIOLATION workspace=${v.workspace} agent=${v.agent} dispatch=${v.dispatchId ?? 'unknown'}${enforce ? ` stop=${v.stop}` : ''}`);
  const report = { cp6: 'host-workspace-detector', ticket: 'JAM-356', enforce, ...ignored, violations, lines };
  return { code: EXIT_VIOLATIONS, stdout: `${JSON.stringify(report, null, 2)}\n`, stderr: '' };
}

/** @param {string[]} argv @returns {{enforce: boolean, ignoreDone: boolean, allow: string[], help: boolean, error?: string}} */
export function parseArgs(argv) {
  const options = { enforce: false, ignoreDone: false, allow: [], help: false };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (flag === '--help' || flag === '-h') { options.help = true; return options; }
    if (flag === '--enforce') { options.enforce = true; continue; }
    if (flag === '--ignore-done') { options.ignoreDone = true; continue; }
    if (flag === '--allow') {
      const value = argv[++i];
      if (!value) { options.error = '--allow requires a value'; return options; }
      options.allow.push(value);
      continue;
    }
    options.error = `unknown option ${flag}`;
    return options;
  }
  return options;
}

const HELP = `Usage: node scripts/cp6-detect.mjs [--enforce] [--ignore-done] [--allow <path-substring>]...

CP6/JAM-356 detector: lists agents running in repo child workspaces and flags
those on host/local (agents on sdlc-computer or any sdlc-* environment are
allowed; bot home folders and non-repo folders are never violations).

  --enforce        actually stop violations with orca orchestration worker-stop
                   (default is dry-run: report only)
  --ignore-done    skip exact state done; count ignoredDone in violation reports
                   (done-only results exit 0 silently, including with --enforce)
  --allow <s>      skip workspaces whose path contains <s> (repeatable);
                   also read from CP6_ALLOW (comma-separated)

Exit codes: 0 no violations (silent), 10 violations (JSON report on stdout),
2 tool error (fail closed). Never messages anyone; the caller tells Patricia.
`;

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.error) {
    process.stderr.write(`cp6: ${options.error}\n${HELP}`);
    process.exitCode = EXIT_TOOL_ERROR;
    return;
  }
  if (options.help) {
    process.stdout.write(HELP);
    return;
  }
  const allow = [...options.allow, ...((process.env.CP6_ALLOW ?? '').split(',').map(s => s.trim()).filter(Boolean))];
  const { code, stdout, stderr } = await cp6Detect({ enforce: options.enforce, ignoreDone: options.ignoreDone, allow });
  if (stdout) process.stdout.write(stdout);
  if (stderr) process.stderr.write(stderr);
  process.exitCode = code;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
