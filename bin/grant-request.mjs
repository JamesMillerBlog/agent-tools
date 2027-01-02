#!/usr/bin/env node
// grant-request.mjs <repo>#<pr>[@sha] ... [--exp-hours N] [--no-open]
// One command: resolve heads (public API), check readiness, open the grant page, receive the signed grant on
// loopback, verify it for every entry, write it to ~/.sdlc/grants/<timestamp>.txt (0600). No credential is read here.
// Exit 0 grant saved, 1 refused or failed, 2 usage.
import { mkdir, chmod, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createReceiver } from './lib/grant-receiver.mjs';
import { containerReadiness } from './lib/container.mjs';
import { parseEntryArgs, parseExpHours, resolveEntry, blockingReasons, isoSeconds, buildPageUrl, checkGrantForRequest, entryKey, canonical } from '../src/lib/grant-flow.js';
import { authenticatedReadApi } from '../src/lib/github-read-auth.js';

const USAGE = 'usage: grant-request.mjs <repo>#<pr>[@sha] ... (1-10) [--exp-hours N (max 24, default 2)] [--no-open]';

// Anonymous GitHub API reads are disabled (JAM-451); use authenticatedReadApi instead.
export function publicApi(_fetchImpl = fetch) {
  return async () => {
    throw new Error('anonymous GitHub API reads are disabled (JAM-451); an app installation token is required');
  };
}

export async function fetchPull(api, repo, pr) {
  const p = await api(`/repos/${repo}/pulls/${pr}`);
  if (p?.state !== 'open') throw new Error(`${repo}#${pr} is not open`);
  return p;
}

export async function fetchHead(api, repo, pr) {
  return (await fetchPull(api, repo, pr)).head?.sha;
}

export async function checkUpToDateWithBase(api, repo, pr, pull, head) {
  const baseRef = pull?.base?.ref || 'main';
  if (pull?.mergeable_state === 'behind') {
    throw new Error(`${repo}#${pr} is behind ${baseRef}; run sdlc pr sync-main ${pr} --contract <path> first`);
  }
  let cmp;
  try {
    cmp = await api(`/repos/${repo}/compare/${encodeURIComponent(baseRef)}...${head}`);
  } catch {
    throw new Error(`cannot verify ${repo}#${pr} is up to date with ${baseRef}; run sdlc pr sync-main ${pr} --contract <path> first`);
  }
  if (!cmp || typeof cmp.behind_by !== 'number' || !Number.isFinite(cmp.behind_by)) {
    throw new Error(`cannot verify ${repo}#${pr} is up to date with ${baseRef} (invalid compare response); run sdlc pr sync-main ${pr} --contract <path> first`);
  }
  if (cmp.behind_by > 0) {
    throw new Error(`${repo}#${pr} is behind ${baseRef} by ${cmp.behind_by} commit(s); run sdlc pr sync-main ${pr} --contract <path> first`);
  }
}

export async function fetchCredential(api, repo) {
  let text;
  try { text = await api(`/repos/${repo}/contents/rules/grant-credential.json?ref=main`, 'application/vnd.github.raw+json'); }
  catch { throw new Error(`cannot read rules/grant-credential.json from ${repo} main (not registered yet?)`); }
  let c;
  try { c = JSON.parse(text); } catch { throw new Error(`rules/grant-credential.json on ${repo} main is not valid JSON`); }
  if (!c || typeof c !== 'object' || typeof c.origin !== 'string' || typeof c.rpId !== 'string') throw new Error(`rules/grant-credential.json on ${repo} main is incomplete`);
  return c;
}

export function originOf(credentials) {
  const origins = new Set([...credentials.values()].map(c => c.origin));
  if (origins.size !== 1) throw new Error('credentials of the requested repos disagree on origin');
  const origin = [...origins][0];
  const u = new URL(origin);
  if (u.protocol !== 'https:' || u.origin !== origin) throw new Error('credential origin must be a bare https origin');
  return origin;
}

export function grantsDir(env = process.env) { return env.SDLC_GRANTS_DIR || join(homedir(), '.sdlc', 'grants'); }

export async function saveGrant(line, dir) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700);
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  const path = join(dir, `${stamp}-${randomBytes(3).toString('hex')}.txt`);
  await writeFile(path, `${line}\n`, { mode: 0o600, flag: 'wx' });
  return path;
}

const openBrowser = url => new Promise((accept, reject) => execFile('open', [url], err => (err ? reject(err) : accept())));

export async function main(argv, deps = {}) {
  const out = deps.stdout ?? (s => process.stdout.write(`${s}\n`));
  const err = deps.stderr ?? (s => process.stderr.write(`${s}\n`));
  const now = deps.now ?? (() => Date.now());
  let list = []; let hours; let noOpen = false;
  try {
    const rest = [];
    for (let i = 0; i < argv.length; i++) {
      if (argv[i] === '--exp-hours') hours = argv[++i];
      else if (argv[i] === '--no-open') noOpen = true;
      else if (argv[i].startsWith('--')) throw new Error(`unknown option ${argv[i]}`);
      else rest.push(argv[i]);
    }
    list = parseEntryArgs(rest);
    hours = parseExpHours(hours);
  } catch (e) { err(`grant-request: ${e.message}\n${USAGE}`); return 2; }

  const api = deps.api ?? authenticatedReadApi({ repo: list[0]?.repo, env: deps.env ?? process.env, mintToken: deps.mintToken, fetchImpl: deps.fetchImpl });
  const readiness = deps.readiness ?? containerReadiness;
  let entries; let credentials;
  try {
    entries = [];
    for (const r of list) {
      const pull = await fetchPull(api, r.repo, r.pr);
      const entry = resolveEntry(r, pull.head?.sha);
      await checkUpToDateWithBase(api, r.repo, r.pr, pull, entry.sha);
      entries.push(entry);
    }
  } catch (e) { err(`grant-request: ${e.message}`); return 1; }

  // Readiness (checks green, no unresolved threads), everything except grant-valid itself.
  let blocked = false;
  try {
    for (const repo of [...new Set(entries.map(e => e.repo))]) {
      const prs = entries.filter(e => e.repo === repo).map(e => e.pr);
      const verdicts = await readiness(repo, prs);
      for (const pr of prs) {
        const reasons = blockingReasons(verdicts.get(pr)?.reasons ?? ['no readiness verdict']);
        if (reasons.length) { blocked = true; err(`grant-request: BLOCKED ${repo}#${pr}: ${reasons.join('; ')}`); }
      }
    }
  } catch (e) { err(`grant-request: ${e.message}`); return 1; }
  if (blocked) return 1;

  let origin;
  try {
    credentials = new Map();
    for (const repo of new Set(entries.map(e => e.repo))) credentials.set(repo, await fetchCredential(api, repo));
    origin = originOf(credentials);
  } catch (e) { err(`grant-request: ${e.message}`); return 1; }

  const exp = isoSeconds(now() + hours * 3600_000);
  const request = { entries: canonical(entries), exp };
  const dir = deps.grantsDir ?? grantsDir();
  const receiver = (deps.createReceiver ?? createReceiver)({
    timeoutMs: deps.timeoutMs,
    check: async line => {
      const heads = new Map();
      for (const e of request.entries) {
        const pull = await fetchPull(api, e.repo, e.pr);
        try {
          await checkUpToDateWithBase(api, e.repo, e.pr, pull, pull.head?.sha);
        } catch (behindErr) {
          return { ok: false, reason: behindErr instanceof Error ? behindErr.message : String(behindErr) };
        }
        heads.set(`${e.repo}#${e.pr}`, pull.head?.sha);
      }
      return checkGrantForRequest({ line, request, heads, credentials, now: now() });
    },
    save: line => saveGrant(line, dir),
  });
  const { returnUrl } = await receiver.start();
  const url = buildPageUrl(origin, request.entries, exp, returnUrl);
  out(`Approve ${request.entries.length} PR(s), expires ${exp}:`);
  for (const e of request.entries) out(`  ${entryKey(e).replace(/@(.{7}).*/, '@$1')}`);
  out(`Page: ${url}`);
  if (!noOpen) { try { await (deps.open ?? openBrowser)(url); } catch { err('grant-request: could not open the browser; open the page URL above yourself'); } }
  const res = await receiver.result;
  if (!res.ok) { err(`grant-request: no grant saved: ${res.reason}`); return 1; }
  out(`Grant saved: ${res.path}`);
  return 0;
}

if (process.argv[1] && realpathSync.native(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
