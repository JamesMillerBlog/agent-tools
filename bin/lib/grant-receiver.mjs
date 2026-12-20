// Loopback-only one-shot receiver for the signed grant line (S3.4).
// 127.0.0.1, random port, random nonce in the path, one POST, 16 KB cap, Host and Origin checks, timeout.
// Serves its own tiny page (same-origin script, no third-party code). The grant arrives in the URL fragment,
// which the browser never sends to a server; the page POSTs it to itself.
import { createServer } from 'node:http';
import { newReturnUrl, newNonce } from '../../src/lib/grant-flow.js';

export const MAX_BODY = 16 * 1024;
export const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;

const pageFor = nonce => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Grant receiver</title>
<meta name="referrer" content="no-referrer"></head>
<body><main><h1>Grant receiver</h1><p id="status" role="status">Receiving…</p></main>
<script src="/r/${nonce}/receive.js"></script></body></html>
`;
const SCRIPT = `(async () => {
  const status = document.getElementById('status');
  const frag = location.hash.slice(1);
  history.replaceState(null, '', location.pathname);
  if (!frag) { status.textContent = 'No grant in the URL. Nothing received.'; return; }
  let line;
  try { line = decodeURIComponent(frag); } catch { status.textContent = 'Grant could not be decoded.'; return; }
  try {
    const res = await fetch(location.pathname + '/post', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: line, credentials: 'omit', referrerPolicy: 'no-referrer' });
    const text = await res.text();
    status.textContent = res.ok ? 'Grant accepted. You can close this tab.' : 'Grant rejected: ' + text.slice(0, 300);
  } catch { status.textContent = 'Could not reach the receiver (it may have timed out). Nothing was saved.'; }
})();
`;
const CSP = "default-src 'none'; script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'";

// deps: {check(line) -> Promise<{ok, reason?}>, save(line) -> Promise<string path>, timeoutMs}
export function createReceiver({ check, save, timeoutMs = DEFAULT_TIMEOUT_MS, nonce = newNonce() }) {
  let server;
  let port = 0;
  let spent = false;
  let timer;
  let settle;
  const result = new Promise(resolve => { settle = resolve; });

  const send = (res, status, body, type = 'text/plain; charset=utf-8', extra = {}) => {
    res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': CSP, ...extra });
    res.end(body);
  };
  const hostOk = req => req.headers.host === `127.0.0.1:${port}`;

  function finish(value) {
    if (!spent) spent = true;
    clearTimeout(timer);
    settle(value);
    // Let the in-flight response flush, then stop listening and drop idle keep-alive sockets.
    setImmediate(() => { server.close(); server.closeIdleConnections?.(); });
  }

  async function handlePost(req, res) {
    if (req.headers.origin !== `http://127.0.0.1:${port}`) return send(res, 403, 'bad origin');
    const declared = req.headers['content-length'];
    if (declared !== undefined && (!/^\d+$/.test(declared) || Number(declared) > MAX_BODY)) {
      send(res, 413, 'too large', undefined, { Connection: 'close' });
      return finish({ ok: false, reason: 'body too large' });
    }
    // The shot is spent from here on: any later request, valid or not, finds the server closing.
    spent = true;
    let size = 0;
    const chunks = [];
    let tooBig = false;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > MAX_BODY) { tooBig = true; break; }
      chunks.push(chunk);
    }
    if (tooBig) { send(res, 413, 'too large', undefined, { Connection: 'close' }); return finish({ ok: false, reason: 'body too large' }); }
    const line = Buffer.concat(chunks).toString('utf8').trim();
    let verdict;
    try { verdict = await check(line); } catch { verdict = { ok: false, reason: 'verification error' }; }
    if (!verdict.ok) { send(res, 422, verdict.reason ?? 'invalid grant'); return finish({ ok: false, reason: verdict.reason ?? 'invalid grant' }); }
    let path;
    try { path = await save(line); } catch { send(res, 500, 'could not save'); return finish({ ok: false, reason: 'could not save grant' }); }
    send(res, 200, 'ok');
    return finish({ ok: true, path });
  }

  function onRequest(req, res) {
    if (!hostOk(req)) return send(res, 403, 'bad host');
    const base = `/r/${nonce}`;
    const url = req.url ?? '';
    if (spent) return send(res, 410, 'gone');
    if (req.method === 'GET' && url === base) return send(res, 200, pageFor(nonce), 'text/html; charset=utf-8');
    if (req.method === 'GET' && url === `${base}/receive.js`) return send(res, 200, SCRIPT, 'text/javascript; charset=utf-8');
    if (req.method === 'POST' && url === `${base}/post`) {
      return handlePost(req, res).catch(() => { try { send(res, 500, 'error'); } catch { /* socket gone */ } finish({ ok: false, reason: 'receiver error' }); });
    }
    return send(res, 404, 'not found');
  }

  async function start() {
    server = createServer(onRequest);
    server.maxHeadersCount = 50;
    server.headersTimeout = 10_000;
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    port = server.address().port;
    timer = setTimeout(() => finish({ ok: false, reason: 'timed out waiting for the grant' }), timeoutMs);
    timer.unref?.();
    return { port, nonce, returnUrl: newReturnUrl(port, nonce) };
  }

  return { start, result, close: () => finish({ ok: false, reason: 'closed' }) };
}
