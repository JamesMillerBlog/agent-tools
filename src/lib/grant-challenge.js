// Pure grant v2 challenge function, no imports. Runs in Node and in browsers (WebCrypto).
// grant-page-src/challenge.js is a byte-identical vendored copy (test/grant-page.test.js enforces it).
// Must agree with buildChallenge in src/lib/grant.js (also enforced by that test).
export const GRANT_PREFIX = 'sdlc-grant-v2';

export function challengeText(entries, exp) {
  const body = entries.map(e => `${e.repo}#${e.pr}@${e.sha}`).join('\n');
  return `${GRANT_PREFIX}\n${exp}\n${body}`;
}

// SHA-256 digest bytes (Uint8Array) of the challenge text.
export async function challengeBytes(entries, exp) {
  const data = new TextEncoder().encode(challengeText(entries, exp));
  return new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', data));
}

export function toBase64Url(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromBase64Url(text) {
  const pad = '='.repeat((4 - (text.length % 4)) % 4);
  const bin = atob(text.replace(/-/g, '+').replace(/_/g, '/') + pad);
  return Uint8Array.from(bin, c => c.charCodeAt(0));
}

// base64url(SHA-256(challengeText)): identical output to buildChallenge in src/lib/grant.js.
export async function buildChallenge(entries, exp) {
  return toBase64Url(await challengeBytes(entries, exp));
}
