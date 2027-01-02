// Grant page logic (ES module, no build step, no third-party code).
// All PR-provided strings go through textContent only. No HTML parsing APIs.
import config from './config.js';
import { buildChallenge, challengeBytes, toBase64Url, fromBase64Url } from './challenge.js';
import { createContractApp } from '../relay/contract-page.js';

export const MAX_ENTRIES = 10;
// Less than the verifier's 24h cap so a few minutes of clock skew cannot trip exp_too_far.
export const EXP_MS = 23 * 60 * 60 * 1000;
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const SHA40 = /^[0-9a-f]{40}$/;

const compare = (a, b) => (a.repo < b.repo ? -1 : a.repo > b.repo ? 1 : a.pr - b.pr);

// "?pr=owner/name%23143&pr=..." -> {refs:[{repo,pr}], error}
export function parseRefs(search) {
  const values = new URLSearchParams(search).getAll('pr');
  if (values.length === 0) return { refs: [], error: 'No pull requests given. Use ?pr=owner/repo%23number (1 to 10 times).' };
  if (values.length > MAX_ENTRIES) return { refs: [], error: `Too many pull requests (${values.length}). At most ${MAX_ENTRIES}.` };
  const refs = [];
  const seen = new Set();
  for (const v of values) {
    const m = /^([^#]+)#([1-9]\d{0,8})$/.exec(v);
    if (!m || !REPO_RE.test(m[1])) return { refs: [], error: 'Each pr must look like owner/repo#number.' };
    const key = `${m[1]}#${m[2]}`;
    if (seen.has(key)) continue;
    seen.add(key);
    refs.push({ repo: m[1], pr: Number(m[2]) });
  }
  return { refs, error: null };
}

// Loopback return URL, strict literal match. Do not use new URL(): it normalises 127.1, 0x7f.1, user@host etc.
// Must stay identical to RETURN_RE in src/lib/grant-flow.js (test/grant-flow.test.js cross-checks them).
export const RETURN_RE = /^http:\/\/127\.0\.0\.1:([1-9]\d{3,4})\/r\/([A-Za-z0-9_-]{43})$/;
export function validReturn(value) {
  if (typeof value !== 'string' || !RETURN_RE.test(value)) return null;
  return Number(RETURN_RE.exec(value)[1]) <= 65535 ? value : null;
}
const ISO_Z = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
export const MAX_EXP_MS = 24 * 60 * 60 * 1000;

// "?entries=repo%23pr%40sha,repo%23pr%40sha&exp=ISO&return=URL" (local request flow).
// Returns null when there is no entries param (legacy ?pr= mode), else {refs, exp, returnUrl, error}.
export function parseRequest(search, nowMs) {
  const p = new URLSearchParams(search);
  if (!p.has('entries')) return null;
  const fail = error => ({ refs: [], exp: null, returnUrl: null, error });
  const parts = p.get('entries').split(',');
  if (parts.length < 1 || parts.length > MAX_ENTRIES) return fail(`Entries must list 1 to ${MAX_ENTRIES} pull requests.`);
  const refs = []; const seen = new Set();
  for (const v of parts) {
    const m = /^([^#@]+)#([1-9]\d{0,8})@([0-9a-f]{40})$/.exec(v);
    if (!m || !REPO_RE.test(m[1])) return fail('Each entry must look like owner/repo#number@fullsha.');
    const key = `${m[1]}#${m[2]}`;
    if (seen.has(key)) return fail('Duplicate entry.');
    seen.add(key);
    refs.push({ repo: m[1], pr: Number(m[2]), expectedSha: m[3] });
  }
  const exp = p.get('exp');
  if (!exp || !ISO_Z.test(exp) || !Number.isFinite(Date.parse(exp))) return fail('exp must be an ISO time like 2026-12-20T14:00:00Z.');
  const left = Date.parse(exp) - nowMs;
  if (left <= 0) return fail('This request has already expired.');
  if (left > MAX_EXP_MS) return fail('exp is more than 24 hours away.');
  return { refs, exp, returnUrl: validReturn(p.get('return')), returnIgnored: p.has('return') && !validReturn(p.get('return')), error: null };
}

export function canonicalEntries(items) {
  return items.map(i => ({ repo: i.repo, pr: i.pr, sha: i.sha })).sort(compare);
}

export function encodeGrantLine(grant) {
  const obj = { exp: grant.exp, entries: grant.entries, credId: grant.credId, authenticatorData: grant.authenticatorData, clientDataJSON: grant.clientDataJSON, signature: grant.signature };
  return `sdlc-grant-v2 ${toBase64Url(new TextEncoder().encode(JSON.stringify(obj)))}`;
}

export const RESTRICTED_GRANT_PREFIX = 'sdlc-restricted-grant-v1';
// Bounded changed-file pagination, mirroring the 3000-file cap of the gate and
// grant-valid enforcement (30 pages of 100).
export const MAX_PR_FILE_PAGES = 30;
const RESTRICTED_KIND = 'restricted-files';

// Canonical JSON with recursively sorted keys, vendored byte-for-byte from
// canonicalContract in src/lib/contract-format.js: the page must not import node
// modules, and the signed challenge has to match restrictedGrantChallenge in
// src/lib/restricted-grant.js exactly.
function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object')
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  return JSON.stringify(value);
}

// Restricted-files grant challenge text; identical output to restrictedGrantChallenge
// in src/lib/restricted-grant.js.
function restrictedChallengeText(base) {
  return `${RESTRICTED_GRANT_PREFIX}\n${canonicalJson({ kind: RESTRICTED_KIND, repo: base.repo, pr: base.pr, head: base.head, files: base.files, exp: base.exp })}`;
}

// `.sdlc/protected-paths` glob semantics, vendored from globToRegExp in
// src/lib/protected.js (whole-path match; ** crosses /, * and ? do not).
export function protectedGlobToRegExp(glob) {
  let source = '';
  for (let i = 0; i < glob.length; i++) {
    const char = glob[i];
    if (char === '*' && glob[i + 1] === '*') { i++; source += '.*'; }
    else if (char === '*') source += '[^/]*';
    else if (char === '?') source += '[^/]';
    else source += char.replace(/[.+^${}()|[\]\\@-]/g, '\\$&');
  }
  return new RegExp(`^${source}$`);
}

// The changed locked files of a PR, mirroring findChangedRestrictedFiles in
// src/lib/restricted-grant.js (a rename lists the renamed-away path too).
export function changedRestrictedFiles(files, globs) {
  const patterns = globs.map(g => protectedGlobToRegExp(g));
  const out = [];
  for (const f of Array.isArray(files) ? files : []) {
    if (!f || typeof f.filename !== 'string') continue;
    // Fail closed on unexpected statuses (e.g. "changed"): a locked path always
    // counts as changed, whatever GitHub calls it. Renames and copies contribute
    // an "added" entry for the new path and, for renames, a "removed" entry for
    // the old path - the same canonical D/A pair every producer and verifier uses.
    const status = ['added', 'modified', 'removed', 'renamed', 'copied'].includes(f.status) ? f.status : 'modified';
    const ownStatus = status === 'renamed' || status === 'copied' ? 'added' : status;
    const names = [f.filename];
    if (status === 'renamed' && typeof f.previous_filename === 'string' && f.previous_filename !== f.filename) names.push(f.previous_filename);
    for (const name of names) {
      if (!patterns.some(p => p.test(name))) continue;
      const own = name === f.filename;
      const sha = !own || ownStatus === 'removed' || typeof f.sha !== 'string' || !SHA40.test(f.sha) ? 'deleted' : f.sha;
      out.push({ path: name, sha, status: own ? ownStatus : 'removed', additions: f.additions, deletions: f.deletions });
    }
  }
  // A rename-and-recreate of the same locked path must yield exactly one entry:
  // first occurrence wins, matching findChangedRestrictedFiles in src/lib/restricted-grant.js.
  const seen = new Set();
  return out
    .filter((f) => (seen.has(f.path) ? false : (seen.add(f.path), true)))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

export const isoSeconds = ms => new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');

function safePrUrl(repo, pr, htmlUrl) {
  const fallback = `${'https:'}//github.com/${repo}/pull/${pr}`;
  if (typeof htmlUrl !== 'string') return fallback;
  try {
    const u = new URL(htmlUrl);
    if (u.protocol === 'https:' && u.hostname === 'github.com' && u.pathname === `/${repo}/pull/${pr}`) {
      return u.href;
    }
  } catch { /* ignore invalid html_url */ }
  return fallback;
}

function checkRunTime(r) {
  const t = Date.parse(r?.completed_at ?? r?.started_at ?? '');
  return Number.isFinite(t) ? t : null;
}

function checkRunId(r) {
  return typeof r?.id === 'number' && Number.isFinite(r.id) ? r.id : null;
}

export function latestCheckRuns(rawRuns) {
  const runs = Array.isArray(rawRuns) ? rawRuns : [];
  const hasOrdering = runs.some(r => checkRunTime(r) !== null || checkRunId(r) !== null);
  if (!hasOrdering) {
    return runs.map(r => ({ name: String(r?.name ?? ''), result: String(r?.conclusion ?? r?.status ?? 'unknown') }));
  }
  const byName = new Map();
  runs.forEach((r, idx) => {
    const name = String(r?.name ?? '');
    const time = checkRunTime(r) ?? -Infinity;
    const id = checkRunId(r) ?? -Infinity;
    const prev = byName.get(name);
    if (!prev || time > prev.time || (time === prev.time && id > prev.id) || (time === prev.time && id === prev.id && idx > prev.idx)) {
      byName.set(name, { name, result: String(r?.conclusion ?? r?.status ?? 'unknown'), time, id, idx });
    }
  });
  return [...byName.values()].map(({ name, result }) => ({ name, result }));
}

const LINEAR_ISSUE_BASE = `${'https:'}//linear.app/james-miller-home-lab/issue/`;
const TICKET_EXACT_RE = /^JAM-\d+$/;
const TICKET_BOUNDARY_RE = /[A-Za-z0-9_-]/;

function appendTicketLinks(doc, container, value) {
  const text = String(value ?? '');
  const re = /JAM-\d+/g;
  let lastIndex = 0;
  let match;
  while ((match = re.exec(text)) !== null) {
    const start = match.index;
    const token = match[0];
    const end = start + token.length;
    const prev = start > 0 ? text[start - 1] : '';
    const next = end < text.length ? text[end] : '';
    if ((prev && TICKET_BOUNDARY_RE.test(prev)) || (next && TICKET_BOUNDARY_RE.test(next))) continue;
    if (!TICKET_EXACT_RE.test(token)) continue;
    if (start > lastIndex) container.append(text.slice(lastIndex, start));
    const link = doc.createElement('a');
    link.className = 'ticket-link';
    link.setAttribute('href', `${LINEAR_ISSUE_BASE}${token}`);
    link.setAttribute('target', '_blank');
    link.setAttribute('rel', 'noopener noreferrer');
    link.textContent = token;
    container.append(link);
    lastIndex = end;
  }
  if (lastIndex < text.length) container.append(text.slice(lastIndex));
}

export function createApp({ document, fetch, credentials, config: cfg = config, now = () => Date.now(), location, win = {}, navigate = url => win.location.assign(url) }) {
  const $ = id => document.getElementById(id);
  const state = { items: [], exp: null, busy: false, request: null };

  function el(tag, text, className) {
    const e = document.createElement(tag);
    if (text !== undefined) e.textContent = String(text);
    if (className) e.className = className;
    return e;
  }

  async function getJson(url) {
    const res = await fetch(url, { headers: { Accept: 'application/vnd.github+json' }, credentials: 'omit', referrerPolicy: 'no-referrer' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }

  async function fetchHead(ref) {
    const pull = await getJson(`${cfg.apiBase}/repos/${ref.repo}/pulls/${ref.pr}`);
    return pull;
  }

  // `.sdlc/protected-paths` read from the default branch only, cached per repo.
  // null = unreadable (fail closed); [] = none (e.g. a repository without the file).
  const protectedGlobsCache = new Map();
  async function loadProtectedGlobs(repo) {
    if (protectedGlobsCache.has(repo)) return protectedGlobsCache.get(repo);
    let globs = null;
    try {
      const file = await getJson(`${cfg.apiBase}/repos/${repo}/contents/.sdlc/protected-paths?ref=main`);
      if (file?.encoding === 'base64' && typeof file.content === 'string') {
        const bytes = Uint8Array.from(atob(file.content.replace(/\s/g, '')), c => c.charCodeAt(0));
        globs = new TextDecoder().decode(bytes).split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.startsWith('#'));
      }
    } catch {
      // Fail closed on 404 too: both allowed repositories ship .sdlc/protected-paths,
      // so a missing list means a broken read, never "no locked paths".
      globs = null;
    }
    protectedGlobsCache.set(repo, globs);
    return globs;
  }

  async function loadItem(ref) {
    const item = { ...ref, title: '', url: safePrUrl(ref.repo, ref.pr), sha: '', state: '', draft: false, checks: [], restricted: [], restrictedApproved: false, refused: null };
    if (!cfg.allowedRepos.includes(ref.repo)) { item.refused = 'Unsupported repository.'; return item; }
    let pull;
    try { pull = await fetchHead(ref); } catch { item.refused = 'Could not load this pull request.'; return item; }
    item.title = typeof pull?.title === 'string' ? pull.title : '';
    item.url = safePrUrl(ref.repo, ref.pr, pull?.html_url);
    item.sha = typeof pull?.head?.sha === 'string' ? pull.head.sha : '';
    item.state = pull?.merged ? 'merged' : String(pull?.state ?? '');
    item.draft = pull?.draft === true;
    if (item.state !== 'open') item.refused = `Pull request is ${item.state || 'not open'}.`;
    else if (item.draft) item.refused = 'Pull request is a draft.';
    else if (!SHA40.test(item.sha)) item.refused = 'Head commit is not a valid sha.';
    if (SHA40.test(item.sha)) {
      try {
        const runs = await getJson(`${cfg.apiBase}/repos/${ref.repo}/commits/${item.sha}/check-runs?per_page=100`);
        item.checks = latestCheckRuns(runs?.check_runs);
      } catch { item.checksError = true; }
    }
    if (!item.refused && SHA40.test(item.sha)) {
      // Restricted files (JAM-428): every changed locked file with its exact blob SHA.
      // Fail closed: an unreadable file list or protected-paths list refuses the PR.
      try {
        // Bounded pagination, mirroring the enforcement helpers' 3000-file cap:
        // only a list that cannot be completed within the cap refuses the PR.
        const files = [];
        for (let page = 1; page <= MAX_PR_FILE_PAGES; page++) {
          const part = await getJson(`${cfg.apiBase}/repos/${ref.repo}/pulls/${ref.pr}/files?per_page=100&page=${page}`);
          if (!Array.isArray(part)) throw new Error('files response is not a list');
          files.push(...part);
          if (part.length < 100) break;
          if (page === MAX_PR_FILE_PAGES) {
            item.refused = 'Could not read every changed file of this pull request (file list too large).';
          }
        }
        if (!item.refused) {
          const globs = await loadProtectedGlobs(ref.repo);
          if (globs === null) item.refused = 'Could not read the protected-paths list of this repository.';
          else {
            item.restricted = changedRestrictedFiles(files, globs);
            // Never request a passkey assertion for a list the verifier cannot accept:
            // at most 64 files, and the serialized grant line (plus the proof fields and
            // the relay's JSON wrapper) must stay under the verifier's 16-KiB input cap.
            if (item.restricted.length > 64) {
              item.refused = 'Too many restricted files for one grant (at most 64).';
            } else {
              // Byte-accurate: the payload is UTF-8 JSON, then base64url-encoded (4/3
              // expansion); 768 bytes cover the proof fields, and the verifier's
              // 16-KiB input cap also bounds the relay's JSON wrapper.
              const payloadBytes = new TextEncoder().encode(JSON.stringify({
                kind: 'restricted-files', repo: ref.repo, pr: ref.pr, head: item.sha, exp: '',
                files: item.restricted.map(f => ({ path: f.path, sha: f.sha, status: f.status })),
              })).length;
              const estimate = RESTRICTED_GRANT_PREFIX.length + 1 + 768
                + Math.ceil(payloadBytes * 4 / 3);
              if (estimate > 15 * 1024) item.refused = 'Restricted-file list too large for one grant line.';
            }
          }
        }
      } catch {
        item.refused = 'Could not read the changed files of this pull request.';
      }
    }
    return item;
  }

  function render() {
    const list = $('list');
    list.textContent = '';
    for (const it of state.items) {
      const card = el('section', undefined, it.refused ? 'pr refused' : 'pr');
      const titleHeading = el('h2');
      appendTicketLinks(document, titleHeading, it.title || '(no title)');
      card.append(titleHeading);
      const refLine = el('p', undefined, 'ref');
      const link = el('a', `${it.repo} #${it.pr}`, 'pr-link');
      link.setAttribute('href', it.url || safePrUrl(it.repo, it.pr));
      link.setAttribute('target', '_blank');
      link.setAttribute('rel', 'noopener noreferrer');
      refLine.append(link);
      card.append(refLine);
      if (it.sha) card.append(el('p', it.sha, 'sha'));
      card.append(el('p', it.refused ? `REFUSED: ${it.refused}` : `State: open${it.draft ? ', draft' : ''}. Will be granted.`, 'state'));
      const ul = el('ul', undefined, 'checks');
      if (it.checksError) ul.append(el('li', 'Checks could not be loaded.'));
      else if (!it.checks.length && it.sha) ul.append(el('li', 'No checks reported.'));
      for (const c of it.checks) {
        // Presentation only: keep the original check text and approval rules unchanged.
        let checkClass = '';
        if (c.result === 'success') checkClass = 'check-pass';
        else if (['failure', 'timed_out', 'cancelled', 'action_required', 'startup_failure', 'stale'].includes(c.result)) checkClass = 'check-error';
        ul.append(el('li', `${c.name}: ${c.result}`, checkClass));
      }
      card.append(ul);
      if (it.restricted?.length) {
        card.append(el('h3', 'Restricted files'));
        const locked = el('ul', undefined, 'restricted');
        for (const f of it.restricted) {
          locked.append(el('li', `${f.status} ${f.path} @ ${f.sha === 'deleted' ? 'deleted' : f.sha.slice(0, 10)} (+${f.additions ?? 0}/-${f.deletions ?? 0})`));
        }
        card.append(locked);
        const box = el('input');
        box.type = 'checkbox';
        box.id = `restricted-approve-${state.items.indexOf(it)}`;
        // Unchecked by default: the exact locked files and hashes above must be
        // reviewed and explicitly ticked before this PR can be signed.
        box.checked = it.restrictedApproved;
        box.addEventListener('change', () => { it.restrictedApproved = box.checked; render(); });
        const label = el('label', 'Approve restricted-file changes for this PR (exact files and hashes above)');
        label.setAttribute('for', box.id);
        card.append(box, label);
        if (!it.restrictedApproved) card.append(el('p', 'Signing stays disabled until this box is ticked.', 'state'));
      }
      list.append(card);
    }
    const grantable = state.items.filter(i => !i.refused);
    const btn = $('sign');
    btn.hidden = grantable.length === 0 || !!state.fatal;
    // One extra tick per PR: signing stays disabled until every PR with restricted
    // files has its restricted-files checkbox ticked.
    btn.disabled = state.busy || grantable.some(i => i.restricted?.length && !i.restrictedApproved);
    if (state.request) $('exp').textContent = grantable.length ? `Grant expires ${state.request.exp} (at most 24 hours from now).${state.request.returnIgnored ? ' The return address was not a local receiver and is ignored; you will copy the grant line instead.' : ''}` : '';
    else $('exp').textContent = grantable.length ? `Grant expires ${isoSeconds(now() + EXP_MS)} (23 hours from now, at most 24 hours).` : '';
  }

  const status = (text, kind) => { const s = $('status'); s.textContent = text; s.className = kind ?? ''; };

  async function load() {
    state.fatal = null;
    $('out').value = '';
    $('output').hidden = true;
    if (!cfg.origin || !cfg.rpId || /\.invalid$/.test(new URL(cfg.origin).hostname)) state.fatal = 'This page is not configured yet (origin and rpId are placeholders).';
    else if (location.origin !== cfg.origin) state.fatal = 'This page is not running on its configured origin. Signing is disabled.';
    state.request = parseRequest(location.search, now());
    const parsed = state.request ?? parseRefs(location.search);
    if (parsed.error) state.fatal = parsed.error;
    if (state.fatal) { state.items = []; render(); status(state.fatal, 'error'); return; }
    status('Loading…');
    state.items = await Promise.all(parsed.refs.map(loadItem));
    if (state.request) {
      // The request pins each head. Anything that differs, or any refusal, blocks the whole batch:
      // the receiver only accepts a grant for exactly the requested entries.
      for (const it of state.items) {
        if (!it.refused && it.sha !== it.expectedSha) it.refused = `Head commit is ${it.sha.slice(0, 7)}, not the requested ${it.expectedSha.slice(0, 7)}.`;
      }
      if (state.items.some(i => i.refused)) state.fatal = 'At least one pull request cannot be approved as requested. Nothing can be signed.';
    }
    render();
    if (state.fatal) { status(state.fatal, 'error'); return; }
    const n = state.items.filter(i => !i.refused).length;
    status(n ? `${n} of ${state.items.length} pull request(s) can be approved.` : 'Nothing can be approved.', n ? '' : 'error');
  }

  async function sign() {
    if (state.busy || state.fatal) return;
    state.busy = true; render();
    try {
      const grantable = state.items.filter(i => !i.refused);
      if (!grantable.length) return;
      // Defense in depth: never rely on the button alone - the restricted-files
      // checkbox of every grantable PR must be ticked before anything is signed.
      if (grantable.some(i => i.restricted?.length && !i.restrictedApproved)) {
        status('Tick the restricted-files box for every pull request that changes locked files first.', 'error');
        return;
      }
      // Re-fetch heads right before signing. Any change aborts: nothing is signed.
      let changed = false;
      for (const it of grantable) {
        let pull;
        try { pull = await fetchHead(it); } catch { changed = true; continue; }
        if (pull?.head?.sha !== it.sha || pull?.state !== 'open' || pull?.draft === true || pull?.merged === true) changed = true;
      }
      if (changed) {
        state.busy = false;
        await load();
        status('A pull request changed since this page loaded. Nothing was signed. Review the refreshed list and try again.', 'error');
        return;
      }
      const entries = canonicalEntries(grantable);
      const exp = state.request ? state.request.exp : isoSeconds(now() + EXP_MS);
      if (state.request && Date.parse(exp) <= now()) { status('This request expired. Nothing was signed.', 'error'); return; }
      const challenge = await challengeBytes(entries, exp);
      const options = { challenge, rpId: cfg.rpId, userVerification: 'required', timeout: 120000 };
      if (cfg.credentialId) options.allowCredentials = [{ type: 'public-key', id: fromBase64Url(cfg.credentialId) }];
      status('Waiting for your passkey…');
      const cred = await credentials.get({ publicKey: options });
      const r = cred?.response;
      if (!r?.authenticatorData || !r?.clientDataJSON || !r?.signature) throw new Error('No assertion returned.');
      const clientDataJSON = toBase64Url(new Uint8Array(r.clientDataJSON));
      const cd = JSON.parse(new TextDecoder().decode(new Uint8Array(r.clientDataJSON)));
      if (cd.type !== 'webauthn.get' || cd.challenge !== await buildChallenge(entries, exp) || cd.origin !== cfg.origin) throw new Error('Assertion does not match what was requested.');
      const line = encodeGrantLine({
        exp, entries,
        credId: toBase64Url(new Uint8Array(cred.rawId)),
        authenticatorData: toBase64Url(new Uint8Array(r.authenticatorData)),
        clientDataJSON,
        signature: toBase64Url(new Uint8Array(r.signature)),
      });
      // Restricted-files grants (JAM-428): one extra passkey assertion per PR that
      // changes locked files, bound to the exact files, head and exp shown above.
      // The head re-check above already proves the file list still matches: the
      // same commit cannot have a different file list.
      const restrictedLines = [];
      for (const it of grantable.filter(i => i.restricted?.length)) {
        const files = it.restricted.map(f => ({ path: f.path, sha: f.sha, status: f.status }));
        const base = { kind: 'restricted-files', repo: it.repo, pr: it.pr, head: it.sha, files, exp };
        const digest = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(restrictedChallengeText(base))));
        const restrictedOptions = { challenge: digest, rpId: cfg.rpId, userVerification: 'required', timeout: 120000 };
        if (cfg.credentialId) restrictedOptions.allowCredentials = [{ type: 'public-key', id: fromBase64Url(cfg.credentialId) }];
        status(`Waiting for your passkey… (restricted files for #${it.pr})`);
        const cred2 = await credentials.get({ publicKey: restrictedOptions });
        const r2 = cred2?.response;
        if (!r2?.authenticatorData || !r2?.clientDataJSON || !r2?.signature) throw new Error('No assertion returned.');
        const cd2 = JSON.parse(new TextDecoder().decode(new Uint8Array(r2.clientDataJSON)));
        if (cd2.type !== 'webauthn.get' || cd2.challenge !== toBase64Url(digest) || cd2.origin !== cfg.origin) throw new Error('Assertion does not match what was requested.');
        restrictedLines.push({
          pr: it.pr,
          line: `${RESTRICTED_GRANT_PREFIX} ${toBase64Url(new TextEncoder().encode(JSON.stringify({
            ...base,
            credId: toBase64Url(new Uint8Array(cred2.rawId)),
            authenticatorData: toBase64Url(new Uint8Array(r2.authenticatorData)),
            clientDataJSON: toBase64Url(new Uint8Array(r2.clientDataJSON)),
            signature: toBase64Url(new Uint8Array(r2.signature)),
          })))}`,
        });
      }
      $('out').value = restrictedLines.length ? [line, ...restrictedLines.map(r => r.line)].join('\n') : line;
      $('output').hidden = false;
      $('signed').textContent = entries.map(e => `${e.repo}#${e.pr} @ ${e.sha.slice(0, 7)}`).join('\n') + `\nexpires ${exp}` + restrictedLines.map(r => `\nrestricted files granted for #${r.pr}`).join('');
      status('Signed. Copy the grant line below.');
      // Relay first and awaited: navigating to the local receiver would abort an in-flight fetch.
      // Every restricted submission result is retained and one terminal status is set
      // after they all finish - never overwriting a merge-grant failure the first
      // call already reported.
      const mergeRelay = await submitToRelay(line, entries, exp);
      const restrictedResults = [];
      for (const r of restrictedLines) restrictedResults.push(await submitRestrictedToRelay(r));
      const restrictedFailed = restrictedResults.filter(r => r && r.ok === false);
      if (mergeRelay?.ok !== false && restrictedResults.length) {
        if (restrictedFailed.length === 1) status(`The relay did not accept ${restrictedFailed[0].what}. Copy the grant line below instead.`, 'error');
        else if (restrictedFailed.length > 1) status(`The relay did not accept ${restrictedFailed.length} restricted-file grant(s). Copy the grant line below instead.`, 'error');
        else status(`Granted: ${entries.length} pull request(s) plus ${restrictedLines.length} restricted-file grant(s) posted by the relay.`);
      }
      if (state.request?.returnUrl) {
        try {
          status('Signed. Sending it to the local receiver…');
          navigate(`${state.request.returnUrl}#${encodeURIComponent(line)}`);
        } catch { status('Signed, but the local receiver could not be reached. Copy the line instead.', 'error'); }
      }
      if (typeof win.GRANT_SUBMIT === 'function') {
        try { await win.GRANT_SUBMIT(line, entries); } catch { status('Signed, but submit hook failed. Copy the line instead.', 'error'); }
      }
    } catch (e) {
      status(`Not signed: ${e?.name === 'NotAllowedError' ? 'cancelled or timed out' : 'error'}.`, 'error');
    } finally {
      state.busy = false; render();
    }
  }

  // One-tap relay (S3.7): POST {line} to relayUrl/grant. Never throws; the line stays
  // visible with the copy button as the fallback whatever happens here.
  async function submitToRelay(line, entries, exp) {
    if (!cfg.relayUrl) return;
    const show = results => {
      const byKey = new Map(results.map(r => [`${r?.repo}#${r?.pr}`, r]));
      $('signed').textContent = entries.map(e => {
        const r = byKey.get(`${e.repo}#${e.pr}`);
        const ok = r?.status === 'posted' || r?.status === 'skipped';
        const why = ok ? '' : ` (${String(r?.reason ?? r?.status ?? 'no result').slice(0, 40)})`;
        return `${ok ? '✓' : '✗'} ${e.repo}#${e.pr} @ ${e.sha.slice(0, 7)}${why}`;
      }).join('\n') + `\nexpires ${exp}`;
    };
    status('Sending to the relay…');
    let res; let body = null;
    try {
      res = await fetch(`${String(cfg.relayUrl).replace(/\/+$/, '')}/grant`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ line }),
        credentials: 'omit', referrerPolicy: 'no-referrer',
      });
      try { body = await res.json(); } catch { body = null; }
    } catch {
      status('Signed, but the relay could not be reached. Copy the grant line below instead.', 'error');
      return { ok: false, what: 'the merge grant' };
    }
    const allOk = res.ok && body?.ok === true && Array.isArray(body.results)
      && body.results.length === entries.length
      && body.results.every(r => r?.status === 'posted' || r?.status === 'skipped');
    if (Array.isArray(body?.results)) show(body.results);
    if (allOk) status(`Granted: ${entries.length} pull request(s) posted by the relay.`);
    else if (Array.isArray(body?.results)) status('The relay did not grant every pull request. See the marks above; copy the grant line below to retry by hand.', 'error');
    else status(`The relay refused (${String(body?.error ?? `HTTP ${res.status}`).slice(0, 40)}). Copy the grant line below instead.`, 'error');
    return { ok: allOk, what: 'the merge grant' };
  }

  // One-tap relay (JAM-428) for a restricted-files grant line: POST {line} to
  // relayUrl/grant. `credentials: 'same-origin'` matches what build-assets.mjs
  // rewrites the v2 relay call to: the private page needs its Access cookie, and a
  // cross-origin public relay gets no credentials either way.
  async function submitRestrictedToRelay({ pr, line }) {
    if (!cfg.relayUrl) return null;
    status(`Sending the restricted-files grant for #${pr} to the relay…`);
    let res; let body = null;
    try {
      res = await fetch(`${String(cfg.relayUrl).replace(/\/+$/, '')}/grant`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ line }),
        credentials: 'same-origin', referrerPolicy: 'no-referrer',
      });
      try { body = await res.json(); } catch { body = null; }
    } catch {
      return { ok: false, what: `the restricted-files grant for #${pr} (relay unreachable)` };
    }
    if (res.ok && body?.ok === true) return { ok: true, what: `the restricted-files grant for #${pr}` };
    return { ok: false, what: `the restricted-files grant for #${pr} (${String(body?.error ?? `HTTP ${res.status}`).slice(0, 40)})` };
  }

  async function copy() {
    const text = $('out').value;
    try { await win.navigator.clipboard.writeText(text); status('Copied.'); }
    catch { $('out').select?.(); status('Select the text and copy it manually.', 'error'); }
  }

  function start() {
    if (
      new URLSearchParams(location.search).get('kind') === 'contract' ||
      new URLSearchParams(location.search).get('kind') === 'contract-batch'
    ) {
      return createContractApp({ document, credentials, fetch, config: cfg, location, now }).start();
    }
    document.title = 'Approve merge grant';
    const heading = $('page-title');
    if (heading) heading.textContent = 'Approve merge grant';
    const label = $('wordmark-label');
    if (label) label.textContent = 'Merge tools';
    const intro = $('intro');
    if (intro) intro.textContent = 'Review the pull requests and commit details, then approve with your passkey.';
    const footer = $('page-footer');
    if (footer) footer.textContent = 'Merge grants / Passkey approval';
    $('sign').addEventListener('click', sign);
    $('copy').addEventListener('click', copy);
    return load();
  }
  return { start, load, sign, copy, state };
}

// Boot in a real browser only. Tests inject their own document.
if (typeof document !== 'undefined' && typeof window !== 'undefined') {
  createApp({ document, fetch: window.fetch.bind(window), credentials: navigator.credentials, location: window.location, win: window }).start();
}
