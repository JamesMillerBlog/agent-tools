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
  const t = Date.parse(r?.completed_at || r?.started_at || '');
  return Number.isFinite(t) ? t : null;
}

function checkRunId(r) {
  return typeof r?.id === 'number' && Number.isFinite(r.id) ? r.id : null;
}

export function latestCheckRuns(rawRuns) {
  const runs = Array.isArray(rawRuns) ? rawRuns : [];
  const hasOrdering = runs.some(r => checkRunTime(r) !== null || checkRunId(r) !== null);
  if (!hasOrdering) {
    return runs.map(r => ({ name: String(r?.name ?? ''), result: String(r?.conclusion || r?.status || 'unknown') }));
  }
  const byName = new Map();
  runs.forEach((r, idx) => {
    const name = String(r?.name ?? '');
    const time = checkRunTime(r) ?? -Infinity;
    const id = checkRunId(r) ?? -Infinity;
    const prev = byName.get(name);
    if (!prev || time > prev.time || (time === prev.time && id > prev.id) || (time === prev.time && id === prev.id && idx > prev.idx)) {
      byName.set(name, { name, result: String(r?.conclusion || r?.status || 'unknown'), time, id, idx });
    }
  });
  return [...byName.values()].map(({ name, result }) => ({ name, result }));
}

function isWorkerApiBase(apiBase, pageOrigin) {
  if (typeof apiBase !== 'string' || !apiBase) return false;
  if (apiBase.startsWith('/')) return true;
  try {
    const u = new URL(apiBase);
    return u.hostname !== 'api.github.com' && u.origin === pageOrigin;
  } catch {
    return false;
  }
}

function formatUtc(iso) {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return String(iso ?? '');
  const d = new Date(ms);
  const p = n => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())} UTC`;
}

function formatTimestamp(iso) {
  const utc = formatUtc(iso);
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return utc;
  try {
    const local = new Intl.DateTimeFormat(undefined, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      timeZoneName: 'short',
    }).format(new Date(ms));
    return `${utc} (${local})`;
  } catch {
    return utc;
  }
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

  async function loadGrantStatus(ref, expectedSha) {
    if (!isWorkerApiBase(cfg.apiBase, location?.origin)) return { state: 'not_granted' };
    try {
      const data = await getJson(`${cfg.apiBase}/repos/${ref.repo}/pulls/${ref.pr}/grant-status`);
      if (data?.state === 'already_granted') {
        const shaOk = typeof data.headSha === 'string' && SHA40.test(data.headSha) && data.headSha === expectedSha;
        const expMs = typeof data.exp === 'string' && data.exp.length > 0 ? Date.parse(data.exp) : NaN;
        const expOk = Number.isFinite(expMs) && expMs > now();
        if (shaOk && expOk) {
          return {
            state: 'already_granted',
            headSha: data.headSha,
            grantedAt: typeof data.grantedAt === 'string' ? data.grantedAt : '',
            exp: data.exp,
            author: typeof data.author === 'string' ? data.author : '',
          };
        }
        return { state: 'not_granted' };
      }
      if (data?.state === 'needs_exception_grant') {
        const exceptionPaths = Array.isArray(data.exceptionPaths)
          ? data.exceptionPaths.filter(p => typeof p === 'string' && p.length > 0).slice(0, 64)
          : [];
        return { state: 'needs_exception_grant', exceptionPaths };
      }
      if (data?.state === 'contract_gate_failed') {
        return { state: 'contract_gate_failed' };
      }
      if (data?.state === 'stale_head' && typeof data.grantedHeadSha === 'string' && SHA40.test(data.grantedHeadSha)) {
        return { state: 'stale_head', grantedHeadSha: data.grantedHeadSha };
      }
      if (data?.state === 'expired' && typeof data.exp === 'string') {
        return { state: 'expired', exp: data.exp };
      }
    } catch { /* degrade safely: never claim granted when endpoint is absent or fails */ }
    return { state: 'not_granted' };
  }

  async function loadItem(ref) {
    const item = { ...ref, title: '', url: safePrUrl(ref.repo, ref.pr), sha: '', state: '', draft: false, checks: [], refused: null, grantStatus: { state: 'not_granted' } };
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
      if (!item.refused) item.grantStatus = await loadGrantStatus(ref, item.sha);
    }
    return item;
  }

  function render() {
    const list = $('list');
    list.textContent = '';
    for (const it of state.items) {
      const gs = it.grantStatus?.state ?? 'not_granted';
      const isGranted = !it.refused && gs === 'already_granted';
      const card = el('section', undefined, it.refused ? 'pr refused' : isGranted ? 'pr already-granted' : 'pr');
      card.append(el('h2', it.title || '(no title)'));
      const refLine = el('p', undefined, 'ref');
      const link = el('a', `${it.repo} #${it.pr}`, 'pr-link');
      link.setAttribute('href', it.url || safePrUrl(it.repo, it.pr));
      link.setAttribute('target', '_blank');
      link.setAttribute('rel', 'noopener noreferrer');
      refLine.append(link);
      card.append(refLine);
      if (it.sha) card.append(el('p', it.sha, 'sha'));
      if (it.refused) {
        card.append(el('p', `REFUSED: ${it.refused}`, 'state'));
      } else if (isGranted) {
        card.append(el('span', 'Already granted', 'grant-badge already-granted-badge'));
        const parts = [`Already granted for ${it.sha.slice(0, 7)}`];
        if (it.grantStatus.grantedAt) parts.push(`granted ${formatTimestamp(it.grantStatus.grantedAt)}`);
        if (it.grantStatus.exp) parts.push(`expires ${formatTimestamp(it.grantStatus.exp)}`);
        let detail = parts.join(' — ');
        if (it.grantStatus.author) detail += ` (posted by ${it.grantStatus.author}; signature is authority)`;
        card.append(el('p', detail, 'state grant-already-detail'));
      } else if (gs === 'needs_exception_grant') {
        card.append(el('span', 'Waiting', 'grant-badge waiting-badge'));
        const list = it.grantStatus.exceptionPaths?.length ? ` (${it.grantStatus.exceptionPaths.join(', ')})` : '';
        card.append(el('p', `Passkey grant present, but a separate exception grant (sdlc-grant-exception-v1) is required${list}. Waiting.`, 'state'));
      } else if (gs === 'contract_gate_failed') {
        card.append(el('span', 'Waiting', 'grant-badge waiting-badge'));
        card.append(el('p', 'Passkey grant present, but contract gate (contract-gate-enrolled) is not passing on the current head. Waiting.', 'state'));
      } else if (gs === 'stale_head') {
        card.append(el('span', 'Waiting', 'grant-badge waiting-badge'));
        card.append(el('p', `Grant for older head ${it.grantStatus.grantedHeadSha.slice(0, 7)} is void (current head is ${it.sha.slice(0, 7)}). Waiting for grant.`, 'state'));
      } else if (gs === 'expired') {
        card.append(el('span', 'Waiting', 'grant-badge waiting-badge'));
        card.append(el('p', `Previous grant expired at ${formatTimestamp(it.grantStatus.exp)}. Waiting for grant.`, 'state'));
      } else {
        card.append(el('span', 'Waiting', 'grant-badge waiting-badge'));
        card.append(el('p', `Waiting for grant. State: open${it.draft ? ', draft' : ''}. Will be granted.`, 'state'));
      }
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
      list.append(card);
    }
    const grantable = state.items.filter(i => !i.refused && i.grantStatus?.state !== 'already_granted');
    const alreadyCount = state.items.filter(i => !i.refused && i.grantStatus?.state === 'already_granted').length;
    const btn = $('sign');
    btn.hidden = grantable.length === 0 || !!state.fatal;
    btn.disabled = state.busy;
    btn.textContent = alreadyCount > 0 ? `Approve ${grantable.length} ungranted PR(s)` : 'Approve with passkey';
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
      else if (state.items.some(i => i.grantStatus?.state === 'already_granted')) state.fatal = 'At least one pull request already has a valid grant for its current head. Nothing can be signed.';
    }
    render();
    if (state.fatal) { status(state.fatal, 'error'); return; }
    const n = state.items.filter(i => !i.refused && i.grantStatus?.state !== 'already_granted').length;
    const alreadyCount = state.items.filter(i => !i.refused && i.grantStatus?.state === 'already_granted').length;
    if (n === 0 && alreadyCount > 0) status('All pull requests already have a valid grant for their current head.');
    else status(n ? `${n} of ${state.items.length} pull request(s) can be approved.` : 'Nothing can be approved.', n ? '' : 'error');
  }

  async function sign() {
    if (state.busy || state.fatal) return;
    state.busy = true; render();
    try {
      const grantable = state.items.filter(i => !i.refused && i.grantStatus?.state !== 'already_granted');
      if (!grantable.length) return;
      // Re-fetch heads right before signing. Any change aborts: nothing is signed.
      let changed = false;
      for (const it of grantable) {
        let pull;
        try { pull = await fetchHead(it); } catch { changed = true; continue; }
        if (pull?.head?.sha !== it.sha || pull?.state !== 'open' || pull?.draft === true || pull?.merged === true) {
          changed = true;
          continue;
        }
        const latestStatus = await loadGrantStatus(it, it.sha);
        if (latestStatus.state === 'already_granted') changed = true;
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
      $('out').value = line;
      $('output').hidden = false;
      $('signed').textContent = entries.map(e => `${e.repo}#${e.pr} @ ${e.sha.slice(0, 7)}`).join('\n') + `\nexpires ${exp}`;
      status('Signed. Copy the grant line below.');
      // Relay first and awaited: navigating to the local receiver would abort an in-flight fetch.
      await submitToRelay(line, entries, exp);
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
      return;
    }
    const allOk = res.ok && body?.ok === true && Array.isArray(body.results)
      && body.results.length === entries.length
      && body.results.every(r => r?.status === 'posted' || r?.status === 'skipped');
    if (Array.isArray(body?.results)) show(body.results);
    if (allOk) status(`Granted: ${entries.length} pull request(s) posted by the relay.`);
    else if (Array.isArray(body?.results)) status('The relay did not grant every pull request. See the marks above; copy the grant line below to retry by hand.', 'error');
    else status(`The relay refused (${String(body?.error ?? `HTTP ${res.status}`).slice(0, 40)}). Copy the grant line below instead.`, 'error');
  }

  async function copy() {
    const text = $('out').value;
    try { await win.navigator.clipboard.writeText(text); status('Copied.'); }
    catch { $('out').select?.(); status('Select the text and copy it manually.', 'error'); }
  }

  function start() {
    if (new URLSearchParams(location.search).get('kind') === 'contract') {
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
