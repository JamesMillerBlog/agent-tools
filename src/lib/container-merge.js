// @ts-check
import { readAppToken } from './github.js';

const GITHUB_API = 'https://api.github.com';
const API_VERSION = '2022-11-28';
const REQUEST_TIMEOUT_MS = 30_000;
const FORBIDDEN_ARG = /(^|[\s=_-])(admin|bypass|force)/i;
const HEX40 = /^[0-9a-f]{40}$/i;
const MERGE_METHODS = new Set(['SQUASH', 'MERGE', 'REBASE']);

const MERGE_MUTATION = `mutation($pullRequestId:ID!,$expectedHeadOid:GitObjectID!,$mergeMethod:PullRequestMergeMethod!){
  mergePullRequest(input:{pullRequestId:$pullRequestId,expectedHeadOid:$expectedHeadOid,mergeMethod:$mergeMethod}){
    pullRequest{merged state mergeCommit{oid}}
  }
}`;

const ALLOWED_REST_PATTERNS = [
  /^repos\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/contents\/.+$/,
  /^repos\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/issues\/[1-9]\d*\/comments$/,
  /^repos\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/commits\/[0-9a-f]{40}\/check-runs$/i,
  /^repos\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/commits\/[0-9a-f]{40}$/i,
  /^repos\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/commits$/,
  /^repos\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/rules\/branches\/main$/,
  /^repos\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/check-runs\/[1-9]\d*\/annotations$/,
  /^repos\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/pulls\/[1-9]\d*\/files$/,
  /^repos\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/rulesets\/rule-suites$/,
  /^repos\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/rulesets\/rule-suites\/[1-9]\d*$/,
];

/**
 * Strip GraphQL comments and string literals using a state-aware scanner so
 * quotes inside comments cannot swallow later operations and comments end at
 * both CR and LF. Returns null if a string or block string is unterminated.
 * @param {string} doc
 * @returns {string | null}
 */
function stripGraphQLCommentsAndStrings(doc) {
  let out = '';
  let i = 0;
  const len = doc.length;

  while (i < len) {
    const ch = doc[i];
    if (ch === '#') {
      // GraphQL comment runs until CR or LF.
      while (i < len && doc[i] !== '\n' && doc[i] !== '\r') i++;
      out += ' ';
    } else if (ch === '"' && doc[i + 1] === '"' && doc[i + 2] === '"') {
      // GraphQL block string literal.
      i += 3;
      let closed = false;
      while (i < len) {
        if (doc[i] === '\\' && doc[i + 1] === '"' && doc[i + 2] === '"' && doc[i + 3] === '"') {
          i += 4;
        } else if (doc[i] === '"' && doc[i + 1] === '"' && doc[i + 2] === '"') {
          i += 3;
          closed = true;
          break;
        } else {
          i++;
        }
      }
      if (!closed) return null;
      out += '""';
    } else if (ch === '"') {
      // GraphQL single-line string literal.
      i++;
      let closed = false;
      while (i < len) {
        const sc = doc[i];
        if (sc === '\\') {
          i += 2;
        } else if (sc === '"') {
          i++;
          closed = true;
          break;
        } else if (sc === '\n' || sc === '\r') {
          break;
        } else {
          i++;
        }
      }
      if (!closed) return null;
      out += '""';
    } else {
      out += ch;
      i++;
    }
  }

  return out;
}

/**
 * Returns true only for pure read-only GraphQL query documents.
 * Refuses mutations, subscriptions, empty docs, and shorthand operations.
 * @param {unknown} doc
 */
export function isPureGraphQLQuery(doc) {
  if (typeof doc !== 'string' || !doc.trim()) return false;
  const stripped = stripGraphQLCommentsAndStrings(doc);
  if (stripped === null) return false;
  if (!/^\s*query\b/.test(stripped)) return false;
  if (/\b(mutation|subscription)\b/i.test(stripped)) return false;
  return true;
}

/**
 * Closed allowlist of REST GET endpoints read by bin/merge-pr.mjs.
 * @param {unknown} endpoint
 */
export function isAllowedReadEndpoint(endpoint) {
  if (typeof endpoint !== 'string' || !endpoint) return false;
  if (/\s/.test(endpoint) || endpoint.includes('\\') || endpoint.startsWith('/')) return false;
  if (/^[a-z]+:\/\//i.test(endpoint)) return false;
  const qIdx = endpoint.indexOf('?');
  const pathname = qIdx === -1 ? endpoint : endpoint.slice(0, qIdx);
  if (pathname.includes('//')) return false;
  if (pathname.split('/').some(seg => seg === '..' || seg === '.' || /%2e/i.test(seg))) return false;
  const cmpMatch = /^repos\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/compare\/([^/]+)\.\.\.[0-9a-f]{40}$/i.exec(pathname);
  if (cmpMatch) {
    const encodedBase = cmpMatch[1];
    if (!/^(?:[A-Za-z0-9_.!~*'()-]|%[0-9A-Fa-f]{2})+$/.test(encodedBase)) return false;
    const parts = encodedBase.split(/%2F/i);
    return parts.every((p, i) => {
      if (!p.length) return false;
      let decoded;
      try {
        decoded = decodeURIComponent(p);
      } catch {
        return false;
      }
      if (!decoded.length || decoded === '.' || decoded === '..' || decoded.includes('..')) return false;
      if (decoded.includes('/') || decoded.includes('\\')) return false;
      if (/[\x00-\x20\x7f~^:?*[]/.test(decoded) || decoded.includes('@{')) return false;
      if (decoded.startsWith('.') || decoded.endsWith('.lock')) return false;
      if (i === parts.length - 1 && decoded.endsWith('.')) return false;
      return true;
    });
  }
  return ALLOWED_REST_PATTERNS.some(re => re.test(pathname));
}

/**
 * Parse a `-f`/`-F` key=value argument.
 * @param {string} kv
 * @param {boolean} coerce
 */
function parseField(kv, coerce) {
  const eq = kv.indexOf('=');
  if (eq <= 0) throw new Error('refused: malformed GraphQL field argument');
  const key = kv.slice(0, eq);
  const raw = kv.slice(eq + 1);
  if (!coerce) return [key, raw];
  if (raw === 'true') return [key, true];
  if (raw === 'false') return [key, false];
  if (raw === 'null') return [key, null];
  if (/^-?\d+$/.test(raw)) return [key, Number(raw)];
  return [key, raw];
}

/**
 * Build a gh-compatible read-only transport backed by /run/sdlc/token over HTTPS.
 * Reads the token fresh on every call; never caches or falls back to host logins.
 * @param {{ readToken?: () => Promise<string>, fetchImpl?: typeof fetch }} [options]
 */
export function createContainerMergeTransport({ readToken = readAppToken, fetchImpl = fetch } = {}) {
  /** @param {string[]} args */
  return async function transport(args) {
    if (!Array.isArray(args) || args.length === 0) {
      throw new Error('refused: empty transport arguments');
    }
    for (const a of args) {
      if (typeof a !== 'string') throw new Error('refused: non-string argument');
      if (FORBIDDEN_ARG.test(a)) {
        throw new Error('refused: argument looks like admin/bypass/force');
      }
    }
    if (args[0] !== 'api') {
      throw new Error(`refused: read-only container transport does not allow "${args[0]}"`);
    }

    // GraphQL read-only query mode
    if (args[1] === 'graphql') {
      /** @type {string | null} */
      let query = null;
      /** @type {Record<string, unknown>} */
      const variables = {};
      let accept = 'application/vnd.github+json';

      for (let i = 2; i < args.length; i++) {
        const a = args[i];
        if (a === '-f' || a === '--raw-field' || a === '-F' || a === '--field') {
          const coerce = a === '-F' || a === '--field';
          const next = args[++i];
          if (typeof next !== 'string') throw new Error('refused: missing field value');
          const [k, v] = parseField(next, coerce);
          if (k === 'query') query = String(v);
          else variables[k] = v;
        } else if (a.startsWith('-f') && a.includes('=')) {
          const [k, v] = parseField(a.slice(2), false);
          if (k === 'query') query = String(v);
          else variables[k] = v;
        } else if (a.startsWith('-F') && a.includes('=')) {
          const [k, v] = parseField(a.slice(2), true);
          if (k === 'query') query = String(v);
          else variables[k] = v;
        } else if (a === '-H' || a === '--header') {
          const hdr = args[++i];
          if (typeof hdr === 'string' && /^accept\s*:/i.test(hdr)) {
            accept = hdr.slice(hdr.indexOf(':') + 1).trim();
          } else {
            throw new Error('refused: disallowed header in read-only transport');
          }
        } else {
          throw new Error(`refused: disallowed graphql argument "${a}"`);
        }
      }

      if (!isPureGraphQLQuery(query)) {
        throw new Error('refused: only pure read-only GraphQL queries are allowed');
      }

      const token = await readToken();
      const response = await fetchImpl(`${GITHUB_API}/graphql`, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        headers: {
          Accept: accept,
          Authorization: `Bearer ${token}`,
          'X-GitHub-Api-Version': API_VERSION,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ query, variables }),
      });
      const text = await response.text();
      return {
        code: response.ok ? 0 : 1,
        stdout: text,
        stderr: response.ok ? '' : `HTTP ${response.status}`,
      };
    }

    // Closed REST GET mode
    const endpoint = args[1];
    let accept = 'application/vnd.github+json';
    for (let i = 2; i < args.length; i++) {
      const a = args[i];
      if (a === '-H' || a === '--header') {
        const hdr = args[++i];
        if (typeof hdr === 'string' && /^accept\s*:/i.test(hdr)) {
          accept = hdr.slice(hdr.indexOf(':') + 1).trim();
        } else {
          throw new Error('refused: disallowed header in read-only transport');
        }
      } else if ((a === '-X' || a === '--method') && args[i + 1] === 'GET') {
        i++;
      } else if (a === '-XGET' || a === '--method=GET') {
        // explicit GET is permitted
      } else {
        throw new Error(`refused: disallowed read-only REST argument "${a}"`);
      }
    }

    if (!isAllowedReadEndpoint(endpoint)) {
      throw new Error(`refused: endpoint not in closed read-only allowlist: ${endpoint}`);
    }

    const token = await readToken();
    const response = await fetchImpl(`${GITHUB_API}/${endpoint}`, {
      method: 'GET',
      redirect: 'error',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      headers: {
        Accept: accept,
        Authorization: `Bearer ${token}`,
        'X-GitHub-Api-Version': API_VERSION,
      },
    });
    const text = await response.text();
    return {
      code: response.ok ? 0 : 1,
      stdout: text,
      stderr: response.ok ? '' : `HTTP ${response.status}`,
    };
  };
}

/**
 * Execute exactly one GraphQL mergePullRequest mutation pinned to a 40-hex expectedHeadOid.
 * Never passes admin/bypass/force flags and fails closed on GraphQL errors or merged !== true.
 * @param {{
 *   pullRequestId: string,
 *   expectedHeadOid: string,
 *   mergeMethod?: 'SQUASH' | 'MERGE' | 'REBASE',
 *   readToken?: () => Promise<string>,
 *   fetchImpl?: typeof fetch,
 * }} options
 */
export async function mergePullRequestViaGraphQL({
  pullRequestId,
  expectedHeadOid,
  mergeMethod = 'SQUASH',
  readToken = readAppToken,
  fetchImpl = fetch,
} = /** @type {any} */ ({})) {
  if (typeof pullRequestId !== 'string' || !pullRequestId.trim()) {
    throw new Error('Invalid pullRequestId: non-empty string required');
  }
  if (typeof expectedHeadOid !== 'string' || !HEX40.test(expectedHeadOid)) {
    throw new Error('Invalid expectedHeadOid: must be a 40-hex commit SHA');
  }
  if (!MERGE_METHODS.has(mergeMethod)) {
    throw new Error(`Invalid mergeMethod: ${mergeMethod}`);
  }

  const token = await readToken();
  const response = await fetchImpl(`${GITHUB_API}/graphql`, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'X-GitHub-Api-Version': API_VERSION,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      query: MERGE_MUTATION,
      variables: { pullRequestId, expectedHeadOid, mergeMethod },
    }),
  });

  if (!response.ok) {
    throw new Error(`mergePullRequest failed (HTTP ${response.status})`);
  }

  /** @type {any} */
  let data;
  try {
    data = await response.json();
  } catch {
    throw new Error('mergePullRequest returned invalid JSON');
  }

  if (Array.isArray(data?.errors) && data.errors.length > 0) {
    const msg = data.errors.map((/** @type {any} */ e) => e?.message ?? 'GraphQL error').join('; ');
    throw new Error(`mergePullRequest GraphQL error: ${msg}`);
  }

  const pr = data?.data?.mergePullRequest?.pullRequest;
  if (pr?.merged !== true) {
    throw new Error(`mergePullRequest failed closed: merged=${String(pr?.merged)} state=${String(pr?.state)}`);
  }

  return {
    ok: true,
    state: pr.state,
    mergeCommitOid: pr.mergeCommit?.oid ?? null,
  };
}
