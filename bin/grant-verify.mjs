#!/usr/bin/env node
// Grant format v2 (batch). grant-verify.mjs <credential.json> <grant-line-or-file> --repo R --pr N --head SHA [--now ISO]
// Exit 0 valid, 1 invalid (reason on stderr), 2 usage error.
import { readFileSync, statSync, existsSync } from 'node:fs';
import { verifyGrant, MAX_INPUT_BYTES } from '../src/lib/grant.js';

const usage = msg => { process.stderr.write(`grant-verify: usage: ${msg}\nusage: grant-verify.mjs <credential.json> <grant-line-or-file> --repo R --pr N --head SHA [--now ISO]\n`); process.exit(2); };

const pos = []; const opt = {};
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a.startsWith('--')) {
    const k = a.slice(2);
    if (!['repo', 'pr', 'head', 'now'].includes(k)) usage(`unknown option ${a}`);
    if (i + 1 >= argv.length) usage(`${a} needs a value`);
    opt[k] = argv[++i];
  } else pos.push(a);
}
if (pos.length !== 2) usage('need <credential.json> and <grant-line-or-file>');
if (!opt.repo || !/^[^/\s]+\/[^/\s]+$/.test(opt.repo)) usage('--repo OWNER/NAME required');
if (!/^[1-9]\d*$/.test(opt.pr ?? '')) usage('--pr must be a positive integer');
if (!/^[0-9a-fA-F]{7,64}$/.test(opt.head ?? '')) usage('--head must be a commit sha');
let now = new Date();
if (opt.now !== undefined) { now = new Date(opt.now); if (Number.isNaN(now.getTime())) usage('--now must be an ISO timestamp'); }

let credential;
try { credential = JSON.parse(readFileSync(pos[0], 'utf8')); } catch (e) { usage(`cannot read credential JSON: ${e.code ?? 'parse error'}`); }

let input = pos[1];
if (existsSync(input)) {
  let size;
  try { size = statSync(input).size; } catch { usage('cannot stat grant file'); }
  if (size > MAX_INPUT_BYTES) input = 'x'.repeat(MAX_INPUT_BYTES + 1); // rejected before parsing; file is never read
  else input = readFileSync(input, 'utf8');
}

const r = verifyGrant({ input, credential, expected: { repo: opt.repo, pr: Number(opt.pr), sha: opt.head }, now });
if (r.valid) { process.stdout.write(`valid ${opt.repo}#${opt.pr} @ ${opt.head.slice(0, 7)} (batch of ${r.grant.entries.length})\n`); process.exit(0); }
process.stderr.write(`grant-verify: invalid: ${r.reason}: ${r.detail}\n`);
process.exit(1);
