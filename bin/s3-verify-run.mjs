// S3.2 live verification, run by Patricia ONLY inside an sdlc recipe container, AFTER the S3.2 patches
// (patches/s3/*) and the S3.4 trigger have landed.
//
//   node bin/s3-verify-run.mjs --init <fixture-file>      create a throwaway software authenticator key
//   node bin/s3-verify-run.mjs <owner/repo>               run the check against a throwaway app PR
//
// Env S3_VERIFY_FIXTURE_FILE = path of the fixture file made by --init (private key lives only there,
// mode 0600, never printed). The REAL passkey credential is never used: grant-valid reads
// rules/grant-credential.json from the default branch, so this run is only possible in a window where
// the default branch holds the PUBLIC half of the fixture (--init prints it; Patricia lands it as a
// temporary rules/grant-credential.json and restores the real one afterwards). If the default branch
// holds any other credential the run refuses before touching anything.
//
// Steps: throwaway PR -> assert no grant = red -> post fixture-signed grant comment -> assert green ->
// push a new commit -> assert red again. Never merges. Closes the PR and deletes the branch.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { generateKeyPairSync, createHash, sign } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { githubClient, CONTEXT, ACTIONS_APP_ID } from './grant-valid.mjs';
import { buildChallenge, encodeGrant } from '../src/lib/grant.js';

const sha256 = data => createHash('sha256').update(data).digest();
const b64u = buf => Buffer.from(buf).toString('base64url');

export function makeFixture({ rpId = 'grants.s3-verify.invalid', origin = 'https://grants.s3-verify.invalid' } = {}) {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const credential = {
    credentialId: `s3-verify-${b64u(sha256(`${Date.now()}${Math.random()}`)).slice(0, 12)}`,
    publicKeyJwk: { ...publicKey.export({ format: 'jwk' }), alg: 'ES256' }, rpId, origin, registeredAt: new Date().toISOString(),
  };
  return { credential, privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }) };
}

// Software WebAuthn assertion over the v2 batch challenge (UP+UV set), encoded as a grant line.
export function signGrant(fixture, entries, exp) {
  const { credential } = fixture;
  const authData = Buffer.concat([sha256(credential.rpId), Buffer.from([0x05]), Buffer.alloc(4)]);
  const clientDataJSON = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge: buildChallenge(entries, exp), origin: credential.origin }), 'utf8');
  const signature = sign('sha256', Buffer.concat([authData, sha256(clientDataJSON)]), fixture.privateKeyPem);
  return encodeGrant({ exp, entries, credId: credential.credentialId, authenticatorData: b64u(authData),
    clientDataJSON: b64u(clientDataJSON), signature: b64u(signature) });
}

// Same trusted read as grant-valid: default branch via the API (kept local so this works before and after landing).
async function loadCredential(api, repo) {
  const root = `/repos/${repo}`;
  try {
    const info = await api(root);
    const file = await api(`${root}/contents/rules/grant-credential.json?ref=${encodeURIComponent(info.default_branch || 'main')}`);
    return { credential: JSON.parse(Buffer.from(file.content, 'base64').toString('utf8')) };
  } catch (error) {
    return { reason: `cannot read rules/grant-credential.json from the default branch: ${error.message}` };
  }
}

const sameKey = (a, b) => a?.credentialId === b.credentialId && a?.publicKeyJwk?.x === b.publicKeyJwk.x && a?.publicKeyJwk?.y === b.publicKeyJwk.y;

export async function verify(api, repo, fixture, { now = () => Date.now(), sleep = ms => new Promise(r => setTimeout(r, ms)),
  timeoutMs = 15 * 60_000, pollMs = 15_000, log = () => {} } = {}) {
  const root = `/repos/${repo}`;
  // Refuse unless the trusted default-branch credential is the throwaway one.
  const loaded = await loadCredential(api, repo);
  if (!loaded.credential) return { ok: false, reason: loaded.reason };
  if (!sameKey(loaded.credential, fixture.credential)) {
    return { ok: false, reason: 'default-branch rules/grant-credential.json is not the throwaway fixture credential; refusing (the real credential is never used)' };
  }
  const stamp = now();
  const branch = `s3-verify-${stamp}`;
  const main = await api(`${root}/git/ref/heads/main`);
  await api(`${root}/git/refs`, 'POST', { ref: `refs/heads/${branch}`, sha: main.object.sha });
  let number;
  const file = `docs/${branch}.md`;
  const put = async text => {
    const existing = await api(`${root}/contents/${file}?ref=${branch}`).catch(() => null);
    await api(`${root}/contents/${file}`, 'PUT', { message: 'docs: S3.2 verify throwaway', branch,
      content: Buffer.from(text).toString('base64'), ...(existing?.sha ? { sha: existing.sha } : {}) });
  };
  // Newest published "sdlc / grant-valid" check on a sha, pinned to the Actions app.
  const latestCheck = async sha => {
    const checks = await api(`${root}/commits/${sha}/check-runs?per_page=100`);
    return checks.check_runs.filter(c => c.name === CONTEXT && c.app?.id === ACTIONS_APP_ID).sort((a, b) => b.id - a.id)[0];
  };
  const deadline = () => now() + timeoutMs;
  const waitFor = async (sha, want, label) => {
    const until = deadline();
    for (;;) {
      const check = await latestCheck(sha);
      if (check?.status === 'completed' && check.conclusion === want) return { ok: true, check };
      if (now() >= until) return { ok: false, reason: `${label}: expected ${want}, last seen ${check ? `${check.status}/${check.conclusion}` : 'no check'}` };
      await sleep(pollMs);
    }
  };
  try {
    await put('S3.2 workflow verification throwaway. Never merge.\n');
    const pr = await api(`${root}/pulls`, 'POST', { title: 'S3.2 verify run (throwaway, do not merge)', head: branch, base: 'main',
      body: 'Throwaway app PR for the passkey grant check. Closed automatically.' });
    number = pr.number;
    const sha1 = pr.head.sha;
    log(`opened PR ${number} at ${sha1}`);
    const steps = [];

    let r = await waitFor(sha1, 'failure', 'no grant');
    if (!r.ok) return { ok: false, pr: number, steps, ...r };
    steps.push({ step: 'no grant is red', sha: sha1 });

    const exp = new Date(now() + 3600_000).toISOString();
    const line = signGrant(fixture, [{ repo, pr: number, sha: sha1 }], exp);
    await api(`${root}/issues/${number}/comments`, 'POST', { body: line });
    log('posted fixture-signed grant');
    r = await waitFor(sha1, 'success', 'grant posted');
    if (!r.ok) return { ok: false, pr: number, steps, ...r };
    steps.push({ step: 'fixture grant is green', sha: sha1 });

    await put(`S3.2 workflow verification throwaway, second commit ${now()}. Never merge.\n`);
    const sha2 = (await api(`${root}/pulls/${number}`)).head.sha;
    if (sha2 === sha1) return { ok: false, pr: number, steps, reason: 'new commit did not change the PR head' };
    log(`pushed new head ${sha2}`);
    r = await waitFor(sha2, 'failure', 'after new push');
    if (!r.ok) return { ok: false, pr: number, steps, ...r };
    steps.push({ step: 'new push is red', sha: sha2 });
    return { ok: true, pr: number, steps };
  } finally {
    if (number) await api(`${root}/pulls/${number}`, 'PATCH', { state: 'closed' }).catch(() => {});
    await api(`${root}/git/refs/heads/${branch}`, 'DELETE').catch(() => {});
  }
}

async function main() {
  const args = process.argv.slice(2);
  if (args[0] === '--init') {
    const out = args[1];
    if (!out || args.length !== 2) throw new Error('Usage: node bin/s3-verify-run.mjs --init <fixture-file>');
    if (existsSync(out)) throw new Error('Refusing to overwrite an existing fixture file');
    const fixture = makeFixture();
    writeFileSync(out, JSON.stringify(fixture), { mode: 0o600 });
    // Public half only: this is what Patricia commits as the TEMPORARY rules/grant-credential.json.
    console.log(JSON.stringify(fixture.credential, null, 2));
    return;
  }
  const [repo, extra] = args;
  if (!/^JamesMillerBlog\/(agent-tools|blog)$/.test(repo ?? '') || extra !== undefined) throw new Error('Usage: node bin/s3-verify-run.mjs owner/repo (env S3_VERIFY_FIXTURE_FILE)');
  if (!existsSync('/.dockerenv')) throw new Error('Recipe container required');
  const fixturePath = process.env.S3_VERIFY_FIXTURE_FILE;
  if (!fixturePath) throw new Error('S3_VERIFY_FIXTURE_FILE is required (make one with --init)');
  const fixture = JSON.parse(readFileSync(fixturePath, 'utf8'));
  // No host credentials, gh login, token output, or token arguments.
  const api = githubClient(readFileSync('/run/sdlc/token', 'utf8').trim());
  const result = await verify(api, repo, fixture, { log: line => console.error(line) });
  console.log(JSON.stringify({ repo, ...result }));
  if (!result.ok) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => { console.error(error.message); process.exitCode = 2; });
}
