import { describe, expect, it } from 'vitest';
import {
  formatReport,
  parseArgs,
  runChecks,
} from '../scripts/cloudflare-access-check.mjs';

const PAGE_URL = 'https://grant.example.test/';
const TEAM_DOMAIN = 'example-team.cloudflareaccess.com';

const SEC_HEADERS = {
  'Content-Security-Policy':
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

describe('cloudflare-access-check parseArgs', () => {
  it('parses required --url, --team-domain, --marker, and --expect-open', () => {
    const opts = parseArgs([
      '--url',
      PAGE_URL,
      '--team-domain',
      TEAM_DOMAIN,
      '--marker',
      'custom-marker',
    ]);
    expect(opts.url).toBe(PAGE_URL);
    expect(opts.teamDomain).toBe(TEAM_DOMAIN);
    expect(opts.markers).toEqual(['custom-marker']);
    expect(opts.expectOpen).toBe(false);
    expect(opts.relayPath).toBe('/grant');

    const baseline = parseArgs(['--url', PAGE_URL, '--expect-open']);
    expect(baseline.expectOpen).toBe(true);
  });

  it('requires --team-domain when not using --expect-open', () => {
    expect(() => parseArgs(['--url', PAGE_URL])).toThrow(/--team-domain/);
  });
});

describe('cloudflare-access-check runChecks (protected mode)', () => {
  it('passes when page redirects to Access login, has no grant marker, relay POST refused, no CORS wildcard, and security headers present', async () => {
    const calls = [];
    const fetchFn = async (url, init = {}) => {
      calls.push({ url, method: init.method ?? 'GET', redirect: init.redirect });
      if ((init.method ?? 'GET') === 'GET') {
        return new Response('Redirecting to login', {
          status: 302,
          headers: {
            Location: `https://${TEAM_DOMAIN}/cdn-cgi/access/login/grant.example.test`,
            ...SEC_HEADERS,
          },
        });
      }
      return new Response('Forbidden', {
        status: 302,
        headers: {
          Location: `https://${TEAM_DOMAIN}/cdn-cgi/access/login/grant.example.test`,
          ...SEC_HEADERS,
        },
      });
    };

    const result = await runChecks({
      url: PAGE_URL,
      teamDomain: TEAM_DOMAIN,
      fetchFn,
    });

    expect(result.ok).toBe(true);
    expect(calls[0].redirect).toBe('manual');
    expect(calls[1].method).toBe('POST');
    expect(result.assertions.every((a) => a.pass)).toBe(true);
    expect(formatReport(result)).toContain('PASS page_redirect_to_access');
  });

  it('fails when page is open (200 with grant marker), relay returns 200, CORS wildcard is set, or security headers are missing', async () => {
    const fetchFn = async (_url, init = {}) => {
      if ((init.method ?? 'GET') === 'GET') {
        return new Response('<html><title>Passkey Grant</title></html>', {
          status: 200,
          headers: { 'Access-Control-Allow-Origin': '*' },
        });
      }
      return new Response('{"ok":true}', {
        status: 200,
        headers: { 'Access-Control-Allow-Origin': '*' },
      });
    };

    const result = await runChecks({
      url: PAGE_URL,
      teamDomain: TEAM_DOMAIN,
      fetchFn,
    });

    expect(result.ok).toBe(false);
    const byName = Object.fromEntries(result.assertions.map((a) => [a.name, a]));
    expect(byName.page_redirect_to_access.pass).toBe(false);
    expect(byName.no_grant_content_marker.pass).toBe(false);
    expect(byName.relay_post_refused.pass).toBe(false);
    expect(byName.no_cors_wildcard.pass).toBe(false);
    expect(byName.security_headers.pass).toBe(false);
    expect(formatReport(result)).toContain('FAIL page_redirect_to_access');
  });
});

describe('cloudflare-access-check runChecks (--expect-open baseline mode)', () => {
  it('passes baseline when page is 200 without Access redirect, relay POST is refused, no CORS wildcard, and security headers present', async () => {
    const fetchFn = async (_url, init = {}) => {
      if ((init.method ?? 'GET') === 'GET') {
        return new Response('<html><title>Passkey Grant</title></html>', {
          status: 200,
          headers: SEC_HEADERS,
        });
      }
      return new Response('{"error":"bad_request"}', {
        status: 400,
        headers: SEC_HEADERS,
      });
    };

    const result = await runChecks({
      url: PAGE_URL,
      expectOpen: true,
      fetchFn,
    });

    expect(result.ok).toBe(true);
    expect(result.assertions.every((a) => a.pass)).toBe(true);
    expect(formatReport(result)).toContain('PASS page_open_baseline');
  });

  it('fails baseline if page redirects to Access', async () => {
    const fetchFn = async (_url, init = {}) => {
      if ((init.method ?? 'GET') === 'GET') {
        return new Response('', {
          status: 302,
          headers: {
            Location: `https://${TEAM_DOMAIN}/cdn-cgi/access/login/grant.example.test`,
            ...SEC_HEADERS,
          },
        });
      }
      return new Response('', { status: 403, headers: SEC_HEADERS });
    };

    const result = await runChecks({
      url: PAGE_URL,
      expectOpen: true,
      fetchFn,
    });

    expect(result.ok).toBe(false);
    const byName = Object.fromEntries(result.assertions.map((a) => [a.name, a]));
    expect(byName.page_open_baseline.pass).toBe(false);
  });
});
