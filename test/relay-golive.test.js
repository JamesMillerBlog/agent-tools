// JAM-358 go-live fixes: wrangler config, PKCS#1/PKCS#8 App keys, deploy.sh hygiene.
// Keys are throwaway, generated at runtime, and never printed or written to disk.
import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateKeyPairSync, verify as cryptoVerify } from 'node:crypto';
import { handleRequest, buildAppJwt, pemToRsaPrivateJwk, resetRateLimits } from '../relay/worker.js';
import { encodeGrant } from '../src/lib/grant.js';
import { makeAuthenticator } from './fixtures/soft-authenticator.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const toml = readFileSync(join(root, 'relay/wrangler.toml'), 'utf8');
const NOW = new Date('2026-12-20T12:00:00Z');

describe('wrangler.toml', () => {
  it('main resolves relative to the config file, so the documented root command works', () => {
    const main = /^main = "(.*)"$/m.exec(toml)[1];
    const resolved = resolve(root, 'relay', main);
    expect(existsSync(resolved)).toBe(true);
    expect(resolved).toBe(join(root, 'relay/worker.js'));
    expect(existsSync(resolve(root, main))).toBe(false); // the old root-relative path would not exist from relay/
  });
  it('carries the live public ids and the custom domain route', () => {
    expect(/^APP_ID = "6317207"$/m.test(toml)).toBe(true);
    const inst = JSON.parse(/^INSTALLATIONS_JSON = '(.*)'$/m.exec(toml)[1]);
    expect(inst).toEqual({ 'JamesMillerBlog/agent-tools': 195383939, 'JamesMillerBlog/blog': 195383939 });
    expect(toml).toContain('routes = [{ pattern = "grant.jamesmiller.blog", custom_domain = true }]');
    expect(toml).not.toMatch(/PRIVATE KEY|RELAY_APP_PRIVATE_KEY\s*=/);
  });
  // Offline, no Cloudflare login. Opt in with WRANGLER_JS=<path to wrangler/bin/wrangler.js>
  // (wrangler is not a repo dependency, so CI reports this as skipped, not as passed).
  it.skipIf(!process.env.WRANGLER_JS)('wrangler dry-run builds from the repo root', () => {
    const out = spawnSync(process.execPath, [process.env.WRANGLER_JS, 'deploy', '--config', 'relay/wrangler.toml', '--dry-run', '--outdir', join(root, 'node_modules/.cache/relay-dry-run')], {
      cwd: root, encoding: 'utf8', timeout: 50_000,
      env: { ...process.env, CLOUDFLARE_API_TOKEN: '', WRANGLER_SEND_METRICS: 'false', WRANGLER_HIDE_BANNER: 'true' },
    });
    expect(out.status, out.stderr).toBe(0);
  }, 60_000);
});

describe('deploy.sh', () => {
  const sh = readFileSync(join(root, 'relay/deploy.sh'), 'utf8');
  it('parses, reads no Keychain/token, and never reads the key file except piping it to wrangler stdin', () => {
    expect(spawnSync('sh', ['-n', join(root, 'relay/deploy.sh')]).status).toBe(0);
    expect(sh).not.toMatch(/security |CLOUDFLARE_API_TOKEN|KEYCHAIN/);
    expect(sh).not.toMatch(/\b(cat|head|tail|base64|openssl|xxd|od)\b[^\n]*APP_KEY_PATH/);
    expect(sh).toMatch(/secret put RELAY_APP_PRIVATE_KEY --config relay\/wrangler\.toml < "\$APP_KEY_PATH"/);
  });
});

describe('PKCS#1 and PKCS#8 App keys', () => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pkcs1 = privateKey.export({ type: 'pkcs1', format: 'pem' });
  const pkcs8 = privateKey.export({ type: 'pkcs8', format: 'pem' });

  it('formats are what GitHub (PKCS#1) and the old tests (PKCS#8) use', () => {
    expect(pkcs1).toContain('BEGIN RSA PRIVATE KEY');
    expect(pkcs8).toContain('BEGIN PRIVATE KEY');
  });
  it('both produce the identical JWK', () => {
    expect(pemToRsaPrivateJwk(pkcs1)).toEqual(pemToRsaPrivateJwk(pkcs8));
  });
  it('a PKCS#1 key signs an RS256 JWT that verifies', async () => {
    const jwt = await buildAppJwt(6317207, pemToRsaPrivateJwk(pkcs1), NOW.getTime());
    const [h, p, s] = jwt.split('.');
    expect(cryptoVerify('sha256', Buffer.from(`${h}.${p}`), publicKey, Buffer.from(s, 'base64url'))).toBe(true);
    expect(JSON.parse(Buffer.from(p, 'base64url').toString()).iss).toBe('6317207');
  });
  it('malformed keys throw errors that never contain key material', () => {
    const body = pkcs1.split('\n').slice(1, 4).join('');
    const broken = `-----BEGIN RSA PRIVATE KEY-----\n${body.slice(0, 40)}\n-----END RSA PRIVATE KEY-----\n`;
    for (const bad of [broken, 'not a pem']) {
      let msg = '';
      try { pemToRsaPrivateJwk(bad); } catch (e) { msg = String(e.message); }
      expect(msg).not.toBe('');
      expect(msg).not.toContain(body.slice(0, 20));
    }
  });

  describe('end to end through handleRequest with a PKCS#1 secret', () => {
    const ORIGIN = 'https://james-miller-blog.github.io';
    const a = makeAuthenticator({ rpId: 'james-miller-blog.github.io', origin: ORIGIN, credentialId: 'golive-cred' });
    const TOOLS = 'JamesMillerBlog/agent-tools';
    const SHA = 'a'.repeat(40);
    it('mints the app JWT, posts the comment, and never leaks the key', async () => {
      resetRateLimits();
      const line = encodeGrant(a.assert({ entries: [{ repo: TOOLS, pr: 7, sha: SHA }], exp: '2026-12-21T11:00:00Z' }));
      const seen = [];
      const fetchFn = async (url, init) => {
        seen.push({ url, init });
        const json = body => ({ ok: true, status: 200, json: async () => body });
        if (/\/pulls\/7$/.test(url)) return json({ state: 'open', head: { sha: SHA } });
        if (url.endsWith('/access_tokens')) return json({ token: 'ghs_test' });
        if (/\/comments\?/.test(url)) return json([]);
        return json({ id: 1 });
      };
      const env = { ALLOWED_ORIGIN: ORIGIN, CREDENTIAL_JSON: JSON.stringify(a.credential), APP_ID: '6317207', INSTALLATIONS_JSON: JSON.stringify({ [TOOLS]: 195383939 }), RELAY_APP_PRIVATE_KEY: pkcs1 };
      const req = new Request('https://grant.jamesmiller.blog/grant', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: ORIGIN, 'CF-Connecting-IP': '203.0.113.1' }, body: JSON.stringify({ line }) });
      const res = await handleRequest(req, env, { fetch: fetchFn, now: () => NOW.getTime() });
      const text = await res.text();
      expect(res.status, text).toBe(200);
      expect(JSON.parse(text).results[0].status).toBe('posted');
      const tokenCall = seen.find(c => c.url.endsWith('/195383939/access_tokens'));
      expect(tokenCall.init.headers.Authorization).toMatch(/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/);
      const keyBody = pkcs1.split('\n')[1];
      expect(text).not.toContain(keyBody);
      expect(JSON.stringify(seen.map(c => c.init?.body ?? ''))).not.toContain(keyBody);
    });
  });
});
