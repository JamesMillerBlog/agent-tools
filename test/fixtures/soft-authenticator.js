// Software WebAuthn authenticator for tests: real ES256 keys, real authenticatorData and clientDataJSON.
import { generateKeyPairSync, createHash, sign } from 'node:crypto';

export const b64u = buf => Buffer.from(buf).toString('base64url');
export const sha256 = data => createHash('sha256').update(data).digest();

export function challengeFor({ repo, pr, sha, exp }) {
  return b64u(sha256(Buffer.from(`sdlc-grant-v1\n${repo}\n${pr}\n${sha}\n${exp}`, 'utf8')));
}

export function makeAuthenticator({ rpId = 'grants.example', origin = 'https://grants.example', credentialId = 'cred-1' } = {}) {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const publicKeyJwk = { ...publicKey.export({ format: 'jwk' }), alg: 'ES256' };
  const credential = { credentialId, publicKeyJwk, rpId, origin, registeredAt: '2026-12-20T00:00:00Z' };

  // Returns the grant object (pre-encoding). Overrides let tests build deliberately wrong assertions.
  function assert({ repo, pr, sha, exp, flags = 0x05, rpIdHash, type = 'webauthn.get', clientOrigin = origin,
    crossOrigin, challenge, credId = credentialId, key = privateKey, counter = 0 }) {
    const authData = Buffer.concat([rpIdHash ?? sha256(rpId), Buffer.from([flags]), Buffer.alloc(4)]);
    authData.writeUInt32BE(counter, 33);
    const cd = { type, challenge: challenge ?? challengeFor({ repo, pr, sha, exp }), origin: clientOrigin };
    if (crossOrigin !== undefined) cd.crossOrigin = crossOrigin;
    const clientDataJSON = Buffer.from(JSON.stringify(cd), 'utf8');
    const signature = sign('sha256', Buffer.concat([authData, sha256(clientDataJSON)]), key);
    return { repo, pr, sha, exp, credId, authenticatorData: b64u(authData), clientDataJSON: b64u(clientDataJSON), signature: b64u(signature) };
  }
  return { credential, assert, privateKey };
}

export const encodeGrant = obj => `sdlc-grant-v1 ${b64u(JSON.stringify(obj))}`;
