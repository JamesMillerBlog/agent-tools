// Passkey registration page logic. No dependencies. Output is public data for rules/grant-credential.json.
import config from './config.json' with { type: 'json' };
import { toBase64Url } from './challenge.js';

// Minimal CBOR decoder: unsigned/negative ints, byte/text strings, arrays, maps. Definite lengths only.
export function decodeCbor(bytes, offset = 0) {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let pos = offset;
  const read = depth => {
    if (depth > 8) throw new Error('cbor: too deep');
    if (pos >= view.length) throw new Error('cbor: truncated');
    const ib = view[pos++];
    const major = ib >> 5;
    const info = ib & 31;
    let n;
    if (info < 24) n = info;
    else if (info >= 24 && info <= 27) {
      const len = 1 << (info - 24);
      if (pos + len > view.length) throw new Error('cbor: truncated');
      n = 0;
      for (let i = 0; i < len; i++) n = n * 256 + view[pos++];
      if (!Number.isSafeInteger(n)) throw new Error('cbor: integer too large');
    } else throw new Error('cbor: unsupported length encoding');
    switch (major) {
      case 0: return n;
      case 1: return -1 - n;
      case 2: case 3: {
        if (pos + n > view.length) throw new Error('cbor: truncated');
        const slice = view.slice(pos, pos + n);
        pos += n;
        return major === 2 ? slice : new TextDecoder('utf-8', { fatal: true }).decode(slice);
      }
      case 4: { const a = []; for (let i = 0; i < n; i++) a.push(read(depth + 1)); return a; }
      case 5: {
        const m = new Map();
        for (let i = 0; i < n; i++) { const k = read(depth + 1); m.set(k, read(depth + 1)); }
        return m;
      }
      default: throw new Error('cbor: unsupported type');
    }
  };
  const value = read(0);
  return { value, end: pos };
}

const sha256 = async data => new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', data));
const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

// COSE EC2 ES256 key -> public JWK. Rejects everything else.
export function coseToJwk(cose) {
  if (!(cose instanceof Map)) throw new Error('COSE key is not a map');
  if (cose.get(1) !== 2 || cose.get(3) !== -7 || cose.get(-1) !== 1) throw new Error('Passkey is not an ES256 (P-256) key.');
  const x = cose.get(-2); const y = cose.get(-3);
  if (!(x instanceof Uint8Array) || !(y instanceof Uint8Array) || x.length !== 32 || y.length !== 32) throw new Error('COSE key coordinates are invalid.');
  return { kty: 'EC', crv: 'P-256', x: toBase64Url(x), y: toBase64Url(y), alg: 'ES256' };
}

// attestationObject bytes -> {credentialId (b64url), publicKeyJwk}; checks rpIdHash, UP, UV, AT.
export async function parseAttestation(attestationObject, rpId) {
  const { value: att } = decodeCbor(attestationObject);
  const authData = att instanceof Map ? att.get('authData') : null;
  if (!(authData instanceof Uint8Array) || authData.length < 55) throw new Error('attestation has no usable authData');
  if (!same(authData.subarray(0, 32), await sha256(new TextEncoder().encode(rpId)))) throw new Error('rpIdHash does not match rpId');
  const flags = authData[32];
  if (!(flags & 0x01)) throw new Error('user presence flag missing');
  if (!(flags & 0x04)) throw new Error('user verification flag missing');
  if (!(flags & 0x40)) throw new Error('no attested credential data');
  const idLen = (authData[53] << 8) | authData[54];
  if (idLen < 1 || idLen > 1023 || 55 + idLen > authData.length) throw new Error('credential id length invalid');
  const id = authData.slice(55, 55 + idLen);
  const { value: cose } = decodeCbor(authData, 55 + idLen);
  return { credentialId: toBase64Url(id), publicKeyJwk: coseToJwk(cose) };
}

export function createRegister({ document, credentials, config: cfg = config, now = () => Date.now(), location, win = {} }) {
  const $ = id => document.getElementById(id);
  const status = (t, kind) => { $('status').textContent = t; $('status').className = kind ?? ''; };

  async function register() {
    $('output').hidden = true;
    try {
      if (/\.invalid$/.test(new URL(cfg.origin).hostname)) throw new Error('This page is not configured yet.');
      if (location.origin !== cfg.origin) throw new Error('This page is not running on its configured origin.');
      const challenge = globalThis.crypto.getRandomValues(new Uint8Array(32));
      const userId = globalThis.crypto.getRandomValues(new Uint8Array(16));
      status('Waiting for your passkey…');
      const cred = await credentials.create({ publicKey: {
        rp: { id: cfg.rpId, name: 'Merge grants' },
        user: { id: userId, name: 'grant-signer', displayName: 'Grant signer' },
        challenge,
        pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
        authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' },
        attestation: 'none',
        timeout: 120000,
      } });
      const cd = JSON.parse(new TextDecoder().decode(new Uint8Array(cred.response.clientDataJSON)));
      if (cd.type !== 'webauthn.create' || cd.origin !== cfg.origin || cd.challenge !== toBase64Url(challenge)) throw new Error('Registration response does not match the request.');
      const parsed = await parseAttestation(new Uint8Array(cred.response.attestationObject), cfg.rpId);
      if (parsed.credentialId !== toBase64Url(new Uint8Array(cred.rawId))) throw new Error('Credential id mismatch.');
      const out = { credentialId: parsed.credentialId, publicKeyJwk: parsed.publicKeyJwk, rpId: cfg.rpId, origin: cfg.origin, registeredAt: new Date(now()).toISOString().replace(/\.\d{3}Z$/, 'Z') };
      $('out').value = JSON.stringify(out, null, 2);
      $('output').hidden = false;
      status('Registered. Send the JSON below (public data) to Patricia.');
    } catch (e) {
      status(`Not registered: ${e?.name === 'NotAllowedError' ? 'cancelled or timed out' : (e?.message ?? 'error')}`, 'error');
    }
  }

  async function copy() {
    try { await win.navigator.clipboard.writeText($('out').value); status('Copied.'); }
    catch { status('Select the text and copy it manually.', 'error'); }
  }

  function start() {
    $('register').addEventListener('click', register);
    $('copy').addEventListener('click', copy);
  }
  return { start, register, copy };
}

if (typeof document !== 'undefined' && typeof window !== 'undefined') {
  createRegister({ document, credentials: navigator.credentials, location: window.location, win: window }).start();
}
