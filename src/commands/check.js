// @ts-check
import { execFile } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative } from 'node:path';
import { failure, success } from '../lib/json.js';

export const TOOL_NAMES = /** @type {const} */ ([
  'tsc',
  'eslint',
  'prettier',
  'dependency-cruiser',
  'knip',
]);

const BASELINE_REL_PATH = 'checks/baseline.json';
const CODE_OR_CONFIG_RE =
  /(^|\/)(package(-lock)?\.json|tsconfig(\.[^/]+)?\.json|eslint\.config\.[^/]+|\.prettierrc(\.[^/]+)?|\.dependency-cruiser\.[^/]+|knip\.json)$|^checks\/baseline\.json$|\.(js|mjs|cjs|ts|mts|cts|jsx|tsx)$/;

const KNIP_ISSUE_KEYS = [
  'files',
  'dependencies',
  'devDependencies',
  'optionalPeerDependencies',
  'unlisted',
  'binaries',
  'unresolved',
  'exports',
  'types',
  'enumMembers',
  'classMembers',
  'namespaceMembers',
  'duplicates',
  'catalog',
  'catalogReferences',
  'subpaths',
];

/**
 * @typedef {typeof TOOL_NAMES[number]} ToolName
 * @typedef {Record<string, number>} FileCounts
 * @typedef {Record<ToolName, FileCounts>} CheckCounts
 * @typedef {{ version: number, checks: CheckCounts }} Baseline
 * @typedef {{ check: ToolName, file: string, kind: 'new-file' | 'increased' | 'decreased' | 'cleared', baseline: number, actual: number }} DiffEntry
 * @typedef {{ stdout: string, stderr: string, exitCode: number }} ToolResult
 * @typedef {(tool: ToolName, cwd: string) => Promise<ToolResult>} ToolRunner
 * @typedef {(base: string, cwd: string) => Promise<string[]>} ChangedFilesReader
 */

/** @param {string} target */
function safeRealpath(target) {
  try {
    return realpathSync(target);
  } catch {
    return target;
  }
}

/** @param {string} filePath @param {string} cwd */
function normalizePath(filePath, cwd) {
  const rel = isAbsolute(filePath)
    ? relative(safeRealpath(cwd), safeRealpath(filePath))
    : filePath;
  return rel.replace(/\\/g, '/').replace(/^\.\//, '');
}

/** @param {FileCounts} counts */
function sortCounts(counts) {
  /** @type {FileCounts} */
  const sorted = {};
  for (const key of Object.keys(counts).sort()) {
    if (counts[key] > 0) sorted[key] = counts[key];
  }
  return sorted;
}

/** @param {FileCounts} counts @param {string} file @param {number} delta */
function addCount(counts, file, delta = 1) {
  if (!file || delta <= 0) return;
  counts[file] = (counts[file] ?? 0) + delta;
}

/** @param {string} stdout @param {string} cwd @returns {FileCounts} */
export function parseTscOutput(stdout, cwd) {
  /** @type {FileCounts} */
  const counts = {};
  for (const line of stdout.split('\n')) {
    const match = line.match(/^(.+?)\(\d+,\d+\): error TS\d+:/);
    if (match) addCount(counts, normalizePath(match[1].trim(), cwd), 1);
  }
  return sortCounts(counts);
}

/** @param {string} stdout @param {string} cwd @returns {FileCounts} */
export function parseEslintOutput(stdout, cwd) {
  /** @type {FileCounts} */
  const counts = {};
  const trimmed = stdout.trim();
  if (!trimmed) return counts;
  const parsed = JSON.parse(trimmed);
  if (!Array.isArray(parsed)) throw new Error('unexpected eslint JSON output');
  for (const entry of parsed) {
    const total = (Number(entry.errorCount) || 0) + (Number(entry.warningCount) || 0);
    if (total > 0 && typeof entry.filePath === 'string') {
      addCount(counts, normalizePath(entry.filePath, cwd), total);
    }
  }
  return sortCounts(counts);
}

/** @param {string} stdout @param {string} cwd @returns {FileCounts} */
export function parsePrettierOutput(stdout, cwd) {
  /** @type {FileCounts} */
  const counts = {};
  for (const line of stdout.split('\n')) {
    const trimmed = line.trim();
    if (trimmed) addCount(counts, normalizePath(trimmed, cwd), 1);
  }
  return sortCounts(counts);
}

/** @param {string} stdout @param {string} cwd @returns {FileCounts} */
export function parseDepcruiseOutput(stdout, cwd) {
  /** @type {FileCounts} */
  const counts = {};
  const trimmed = stdout.trim();
  if (!trimmed) return counts;
  const parsed = JSON.parse(trimmed);
  const violations = parsed?.summary?.violations;
  if (!Array.isArray(violations)) throw new Error('unexpected dependency-cruiser JSON output');
  for (const violation of violations) {
    if (typeof violation?.from === 'string') {
      addCount(counts, normalizePath(violation.from, cwd), 1);
    }
  }
  return sortCounts(counts);
}

/** @param {string} stdout @param {string} cwd @returns {FileCounts} */
export function parseKnipOutput(stdout, cwd) {
  /** @type {FileCounts} */
  const counts = {};
  const trimmed = stdout.trim();
  if (!trimmed) return counts;
  const parsed = JSON.parse(trimmed);
  if (Array.isArray(parsed?.files)) {
    for (const file of parsed.files) {
      if (typeof file === 'string') addCount(counts, normalizePath(file, cwd), 1);
    }
  }
  if (Array.isArray(parsed?.issues)) {
    for (const issue of parsed.issues) {
      if (typeof issue?.file !== 'string') continue;
      let total = 0;
      for (const key of KNIP_ISSUE_KEYS) {
        if (Array.isArray(issue[key])) total += issue[key].length;
      }
      if (total > 0) addCount(counts, normalizePath(issue.file, cwd), total);
    }
  }
  return sortCounts(counts);
}

/** @param {ToolName} tool @param {string} stdout @param {string} cwd @returns {FileCounts} */
export function parseToolOutput(tool, stdout, cwd) {
  switch (tool) {
    case 'tsc':
      return parseTscOutput(stdout, cwd);
    case 'eslint':
      return parseEslintOutput(stdout, cwd);
    case 'prettier':
      return parsePrettierOutput(stdout, cwd);
    case 'dependency-cruiser':
      return parseDepcruiseOutput(stdout, cwd);
    case 'knip':
      return parseKnipOutput(stdout, cwd);
  }
}

/** @param {string[]} files */
export function isDocsOnlyDiff(files) {
  if (files.length === 0) return false;
  return files.every((file) => !CODE_OR_CONFIG_RE.test(file.replace(/\\/g, '/')));
}

/** @param {Baseline} baseline @param {CheckCounts} actual */
export function compareBaseline(baseline, actual) {
  /** @type {DiffEntry[]} */
  const regressions = [];
  /** @type {DiffEntry[]} */
  const improvements = [];
  for (const check of TOOL_NAMES) {
    const baseMap = baseline.checks?.[check] ?? {};
    const actualMap = actual[check] ?? {};
    const files = new Set([...Object.keys(baseMap), ...Object.keys(actualMap)]);
    for (const file of [...files].sort()) {
      const baseCount = baseMap[file] ?? 0;
      const actualCount = actualMap[file] ?? 0;
      if (actualCount > baseCount) {
        regressions.push({
          check,
          file,
          kind: baseCount === 0 ? 'new-file' : 'increased',
          baseline: baseCount,
          actual: actualCount,
        });
      } else if (actualCount < baseCount) {
        improvements.push({
          check,
          file,
          kind: actualCount === 0 ? 'cleared' : 'decreased',
          baseline: baseCount,
          actual: actualCount,
        });
      }
    }
  }
  return { ok: regressions.length === 0, regressions, improvements };
}

/** @param {Baseline} baseline @param {CheckCounts} actual */
export function updateBaselineData(baseline, actual) {
  const comparison = compareBaseline(baseline, actual);
  if (!comparison.ok) {
    return { ok: false, baseline, comparison };
  }
  /** @type {CheckCounts} */
  const checks = {
    tsc: {},
    eslint: {},
    prettier: {},
    'dependency-cruiser': {},
    knip: {},
  };
  for (const check of TOOL_NAMES) {
    checks[check] = sortCounts(actual[check] ?? {});
  }
  return { ok: true, baseline: { version: 1, checks }, comparison };
}

/** @param {string} file @param {string[]} args @param {string} cwd @returns {Promise<ToolResult>} */
function execNoShell(file, args, cwd) {
  return new Promise((resolve) => {
    execFile(
      file,
      args,
      { cwd, shell: false, maxBuffer: 50 * 1024 * 1024 },
      (error, stdout, stderr) => {
        const err = /** @type {NodeJS.ErrnoException & { code?: number | string }} */ (error);
        const exitCode = error ? (typeof err.code === 'number' ? err.code : 1) : 0;
        resolve({ stdout: String(stdout ?? ''), stderr: String(stderr ?? ''), exitCode });
      },
    );
  });
}

/** @param {ToolName} tool @param {string} cwd @returns {Promise<ToolResult>} */
export async function defaultRunTool(tool, cwd) {
  const bin = process.execPath;
  switch (tool) {
    case 'tsc':
      return execNoShell(
        bin,
        [join(cwd, 'node_modules/typescript/bin/tsc'), '--noEmit', '--pretty', 'false'],
        cwd,
      );
    case 'eslint':
      return execNoShell(
        bin,
        [
          join(cwd, 'node_modules/eslint/bin/eslint.js'),
          '--no-error-on-unmatched-pattern',
          '--format',
          'json',
          'src',
          'bin',
          'relay',
          'scripts',
          'test',
        ],
        cwd,
      );
    case 'prettier':
      return execNoShell(
        bin,
        [
          join(cwd, 'node_modules/prettier/bin/prettier.cjs'),
          '--no-error-on-unmatched-pattern',
          '--list-different',
          'src/**/*.{js,mjs,cjs,ts,mts,cts}',
          'bin/**/*.{js,mjs,cjs,ts,mts,cts}',
          'relay/**/*.{js,mjs,cjs,ts,mts,cts}',
          'scripts/**/*.{js,mjs,cjs,ts,mts,cts}',
          'test/**/*.{js,mjs,cjs,ts,mts,cts}',
        ],
        cwd,
      );
    case 'dependency-cruiser':
      return execNoShell(
        bin,
        [
          join(cwd, 'node_modules/dependency-cruiser/bin/dependency-cruise.mjs'),
          '--config',
          '.dependency-cruiser.cjs',
          '--output-type',
          'json',
          'src',
          'bin',
          'relay',
          'scripts',
          'test',
        ],
        cwd,
      );
    case 'knip':
      return execNoShell(
        bin,
        [join(cwd, 'node_modules/knip/bin/knip.js'), '--reporter', 'json'],
        cwd,
      );
  }
}

/** @param {string} base @param {string} cwd @returns {Promise<string[]>} */
async function defaultGetChangedFiles(base, cwd) {
  const result = await execNoShell('git', ['diff', '--name-only', `${base}...HEAD`], cwd);
  if (result.exitCode !== 0) return [];
  return result.stdout
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
}

/** @param {string} cwd @returns {Promise<Baseline>} */
async function readBaseline(cwd) {
  const raw = await readFile(join(cwd, BASELINE_REL_PATH), 'utf8');
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || typeof parsed.checks !== 'object') {
    throw new Error('invalid baseline format');
  }
  return /** @type {Baseline} */ (parsed);
}

/** @param {CheckCounts} counts */
function summarizeCounts(counts) {
  /** @type {Record<string, { files: number, total: number }>} */
  const summary = {};
  for (const check of TOOL_NAMES) {
    const entries = Object.values(counts[check] ?? {});
    summary[check] = {
      files: entries.length,
      total: entries.reduce((sum, n) => sum + n, 0),
    };
  }
  return summary;
}

/**
 * @param {{
 *   cwd: string,
 *   updateBaseline?: boolean,
 *   runTool?: ToolRunner,
 * }} options
 */
export async function runCheck(options) {
  const cwd = options.cwd;
  const runTool = options.runTool ?? defaultRunTool;
  const baseline = await readBaseline(cwd);
  /** @type {CheckCounts} */
  const counts = {
    tsc: {},
    eslint: {},
    prettier: {},
    'dependency-cruiser': {},
    knip: {},
  };
  for (const tool of TOOL_NAMES) {
    const res = await runTool(tool, cwd);
    if (
      (tool === 'eslint' || tool === 'dependency-cruiser' || tool === 'knip') &&
      res.exitCode !== 0 &&
      !res.stdout.trim()
    ) {
      throw new Error(`${tool} failed without JSON output (exit ${res.exitCode})`);
    }
    counts[tool] = parseToolOutput(tool, res.stdout, cwd);
  }
  const comparison = compareBaseline(baseline, counts);
  return { counts, summary: summarizeCounts(counts), comparison, baseline };
}

/** @param {string[]} args */
function parseArgs(args) {
  let updateBaseline = false;
  /** @type {string | null} */
  let base = null;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--update-baseline') {
      updateBaseline = true;
    } else if (arg === '--base') {
      const value = args[i + 1];
      if (!value || value.startsWith('-')) {
        return { ok: false, error: '--base requires a git ref' };
      }
      base = value;
      i += 1;
    } else if (arg.startsWith('--base=')) {
      const value = arg.slice('--base='.length);
      if (!value) return { ok: false, error: '--base requires a git ref' };
      base = value;
    } else {
      return { ok: false, error: `unknown option: ${arg}` };
    }
  }
  return { ok: true, updateBaseline, base };
}

/** @param {ReturnType<typeof compareBaseline>} comparison @param {CheckCounts} counts @param {boolean} updated */
function formatHuman(comparison, counts, updated) {
  const lines = [];
  const summary = summarizeCounts(counts);
  for (const check of TOOL_NAMES) {
    const s = summary[check];
    lines.push(`${check}: ${s.total} violation(s) across ${s.files} file(s)`);
  }
  if (comparison.improvements.length > 0) {
    lines.push('');
    lines.push(`Improvements (${comparison.improvements.length}):`);
    for (const item of comparison.improvements) {
      lines.push(`  - [${item.check}] ${item.file}: ${item.baseline} -> ${item.actual}`);
    }
    if (!updated && comparison.ok) {
      lines.push("Note: Run 'sdlc check --update-baseline' to lower the baseline.");
    }
  }
  if (updated) {
    lines.push(`Updated ${BASELINE_REL_PATH}.`);
  }
  return `${lines.join('\n')}\n`;
}

/**
 * @param {string[]} args
 * @param {import('../cli.js').CommandContext} context
 * @param {{ runTool?: ToolRunner, getChangedFiles?: ChangedFilesReader }} [deps]
 */
export async function run(args, context, deps = {}) {
  const parsed = parseArgs(args);
  if (!parsed.ok) return failure(parsed.error ?? 'invalid arguments', 2);

  if (parsed.base && !parsed.updateBaseline) {
    const getChangedFiles = deps.getChangedFiles ?? defaultGetChangedFiles;
    const changed = await getChangedFiles(parsed.base, context.cwd);
    if (isDocsOnlyDiff(changed)) {
      const data = {
        skipped: true,
        reason: 'docs-only change',
        base: parsed.base,
        changedFiles: changed,
      };
      if (!context.json) {
        context.stdout(`Skipped code standards checks (docs-only change against ${parsed.base}).\n`);
      }
      return success(data);
    }
  }

  let checkResult;
  try {
    checkResult = await runCheck({
      cwd: context.cwd,
      updateBaseline: parsed.updateBaseline,
      runTool: deps.runTool,
    });
  } catch {
    return failure(`failed to run checks or read ${BASELINE_REL_PATH}`, 1);
  }

  const { counts, summary, comparison, baseline } = checkResult;

  if (parsed.updateBaseline) {
    const updated = updateBaselineData(baseline, counts);
    if (!updated.ok) {
      const errors = comparison.regressions.map(
        (r) =>
          `[${r.check}] ${r.file}: ${r.kind} (${r.baseline} -> ${r.actual}); refusing to raise baseline`,
      );
      return failure(errors, 1, { updated: false, summary, regressions: comparison.regressions });
    }
    await writeFile(
      join(context.cwd, BASELINE_REL_PATH),
      `${JSON.stringify(updated.baseline, null, 2)}\n`,
      'utf8',
    );
    const data = {
      updated: true,
      summary,
      improvements: comparison.improvements,
      regressions: [],
    };
    if (!context.json) context.stdout(formatHuman(comparison, counts, true));
    return success(data);
  }

  if (!comparison.ok) {
    const errors = comparison.regressions.map(
      (r) => `[${r.check}] ${r.file}: ${r.kind} (${r.baseline} -> ${r.actual})`,
    );
    return failure(errors, 1, {
      skipped: false,
      summary,
      regressions: comparison.regressions,
      improvements: comparison.improvements,
    });
  }

  const data = {
    skipped: false,
    summary,
    regressions: [],
    improvements: comparison.improvements,
    note:
      comparison.improvements.length > 0
        ? "Run 'sdlc check --update-baseline' to lower the baseline."
        : null,
  };
  if (!context.json) context.stdout(formatHuman(comparison, counts, false));
  return success(data);
}
