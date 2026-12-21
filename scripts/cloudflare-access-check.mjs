#!/usr/bin/env node
// Unauthenticated verification for Cloudflare Access protection on the grant page.
// Default mode verifies Access is enforced; --expect-open verifies pre-Access baseline.

import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const DEFAULT_MARKERS = ['Passkey Grant', 'grant-page', 'Register passkey', 'register.html'];
const REDIRECT_STATUSES = new Set([302, 303, 307]);
const REQUIRED_SECURITY_HEADERS = [
  'content-security-policy',
  'x-content-type-options',
  'referrer-policy',
];

export function parseArgs(argv) {
  let url = null;
  let teamDomain = null;
  let relayPath = '/grant';
  let expectOpen = false;
  let help = false;
  const markers = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      help = true;
    } else if (arg === '--expect-open') {
      expectOpen = true;
    } else if (arg === '--url') {
      url = argv[++i] ?? null;
    } else if (arg.startsWith('--url=')) {
      url = arg.slice('--url='.length);
    } else if (arg === '--team-domain') {
      teamDomain = argv[++i] ?? null;
    } else if (arg.startsWith('--team-domain=')) {
      teamDomain = arg.slice('--team-domain='.length);
    } else if (arg === '--marker') {
      const m = argv[++i];
      if (!m) throw new Error('Missing value for --marker');
      markers.push(m);
    } else if (arg.startsWith('--marker=')) {
      const m = arg.slice('--marker='.length);
      if (!m) throw new Error('Missing value for --marker');
      markers.push(m);
    } else if (arg === '--relay-path') {
      relayPath = argv[++i] ?? '/grant';
    } else if (arg.startsWith('--relay-path=')) {
      relayPath = arg.slice('--relay-path='.length);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (!help) {
    if (!url) throw new Error('Missing required --url <pageUrl>');
    if (!expectOpen && !teamDomain) {
      throw new Error('Missing required --team-domain <team.cloudflareaccess.com> (or pass --expect-open)');
    }
  }

  return {
    url,
    teamDomain: teamDomain ? teamDomain.toLowerCase() : null,
    markers: markers.length > 0 ? markers : [...DEFAULT_MARKERS],
    relayPath,
    expectOpen,
    help,
  };
}

function isAccessLocation(location, teamDomain) {
  if (!location) return false;
  try {
    const parsed = new URL(location);
    if (parsed.protocol !== 'https:') return false;
    if (teamDomain) return parsed.hostname.toLowerCase() === teamDomain.toLowerCase();
    return parsed.hostname.toLowerCase().endsWith('.cloudflareaccess.com');
  } catch {
    return false;
  }
}

function isAccessLoginBody(body, teamDomain) {
  const lower = body.toLowerCase();
  const hasAccessHint =
    lower.includes('cloudflare access') ||
    lower.includes('cdn-cgi/access') ||
    lower.includes('one-time pin');
  if (!hasAccessHint) return false;
  return teamDomain ? lower.includes(teamDomain.toLowerCase()) : true;
}

function checkSecurityHeaders(headers) {
  const missing = [];
  for (const name of REQUIRED_SECURITY_HEADERS) {
    const val = headers.get(name);
    if (!val || !val.trim()) {
      missing.push(name);
    } else if (name === 'x-content-type-options' && val.trim().toLowerCase() !== 'nosniff') {
      missing.push(`${name}!=nosniff`);
    }
  }
  return missing;
}

export async function runChecks({
  url,
  teamDomain = null,
  markers = DEFAULT_MARKERS,
  relayPath = '/grant',
  expectOpen = false,
  fetchFn = globalThis.fetch,
}) {
  const parsedUrl = new URL(url);
  const relayUrl = new URL(relayPath, parsedUrl.origin).href;

  const getRes = await fetchFn(parsedUrl.href, {
    method: 'GET',
    redirect: 'manual',
    headers: { Accept: 'text/html' },
  });
  const getBody = await getRes.text();
  const location = getRes.headers.get('location') ?? '';

  const postRes = await fetchFn(relayUrl, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  });
  await postRes.text();

  const assertions = [];

  if (expectOpen) {
    const redirectedToAccess =
      REDIRECT_STATUSES.has(getRes.status) && isAccessLocation(location, teamDomain);
    assertions.push({
      name: 'page_open_baseline',
      pass: getRes.status === 200 && !redirectedToAccess,
      detail: redirectedToAccess
        ? `unexpected Access redirect (${getRes.status} -> ${location})`
        : `HTTP ${getRes.status}`,
    });
  } else {
    const redirected =
      REDIRECT_STATUSES.has(getRes.status) && isAccessLocation(location, teamDomain);
    const loginPage =
      (getRes.status === 200 || getRes.status === 401 || getRes.status === 403) &&
      isAccessLoginBody(getBody, teamDomain);
    assertions.push({
      name: 'page_redirect_to_access',
      pass: redirected || loginPage,
      detail: redirected
        ? `HTTP ${getRes.status} -> ${location}`
        : loginPage
          ? `HTTP ${getRes.status} Access login page`
          : `HTTP ${getRes.status}${location ? ` -> ${location}` : ''} (expected Access redirect to ${teamDomain})`,
    });

    const foundMarkers = markers.filter((marker) =>
      getBody.toLowerCase().includes(marker.toLowerCase()),
    );
    assertions.push({
      name: 'no_grant_content_marker',
      pass: foundMarkers.length === 0,
      detail:
        foundMarkers.length === 0
          ? 'no grant-page content markers present'
          : `found marker(s): ${foundMarkers.join(', ')}`,
    });
  }

  const relayRefused = postRes.status < 200 || postRes.status >= 300;
  assertions.push({
    name: 'relay_post_refused',
    pass: relayRefused,
    detail: `POST ${relayPath} returned HTTP ${postRes.status}`,
  });

  const getCors = getRes.headers.get('access-control-allow-origin') ?? '';
  const postCors = postRes.headers.get('access-control-allow-origin') ?? '';
  const hasWildcardCors = getCors.trim() === '*' || postCors.trim() === '*';
  assertions.push({
    name: 'no_cors_wildcard',
    pass: !hasWildcardCors,
    detail: hasWildcardCors
      ? 'Access-Control-Allow-Origin: * detected'
      : 'no CORS wildcard header',
  });

  const missingHeaders = checkSecurityHeaders(getRes.headers);
  assertions.push({
    name: 'security_headers',
    pass: missingHeaders.length === 0,
    detail:
      missingHeaders.length === 0
        ? REQUIRED_SECURITY_HEADERS.join(', ')
        : `missing/invalid: ${missingHeaders.join(', ')}`,
  });

  return {
    ok: assertions.every((a) => a.pass),
    mode: expectOpen ? 'expect-open' : 'protected',
    url: parsedUrl.href,
    assertions,
  };
}

export function formatReport(result) {
  const lines = result.assertions.map(
    (a) => `${a.pass ? 'PASS' : 'FAIL'} ${a.name}: ${a.detail}`,
  );
  lines.push(`RESULT: ${result.ok ? 'PASS' : 'FAIL'} (${result.mode})`);
  return lines.join('\n');
}

function usage() {
  console.log(
    'Usage: node scripts/cloudflare-access-check.mjs --url <pageUrl> (--team-domain <team.cloudflareaccess.com> | --expect-open) [--marker <text>] [--relay-path /grant]',
  );
}

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
    return;
  }
  if (args.help) {
    usage();
    return;
  }
  const result = await runChecks({
    url: args.url,
    teamDomain: args.teamDomain,
    markers: args.markers,
    relayPath: args.relayPath,
    expectOpen: args.expectOpen,
  });
  console.log(formatReport(result));
  if (!result.ok) process.exitCode = 1;
}

if (
  process.argv[1] &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url
) {
  try {
    await main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
