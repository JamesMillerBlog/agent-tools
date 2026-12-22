import { describe, expect, it } from 'vitest';
import {
  buildApplicationPayload,
  maskEmail,
  parseArgs,
  readApiToken,
  readGithubClientSecret,
  runSetup,
  validateConfig,
} from '../scripts/cloudflare-access-setup.mjs';

const VALID_CONFIG = {
  idp: 'otp',
  accountId: '0123456789abcdef0123456789abcdef',
  hostname: 'grant.example.test',
  teamDomain: 'example-team.cloudflareaccess.com',
  email: 'owner@example.test',
};

const VALID_GITHUB_CONFIG = {
  idp: 'github',
  accountId: '0123456789abcdef0123456789abcdef',
  hostname: 'grant.example.test',
  teamDomain: 'example-team.cloudflareaccess.com',
  email: 'owner@example.test',
  githubLogin: 'owner-handle',
  githubClientId: 'Iv1.0123456789abcdef',
};

const OTP_IDP_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const GITHUB_IDP_ID = 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff';
const APP_ID = '11111111-2222-4333-8444-555555555555';

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('cloudflare-access-setup parseArgs', () => {
  it('defaults to dry-run and parses --config, --idp, and --apply', () => {
    expect(parseArgs(['--config', '/tmp/cfg.json'])).toEqual({
      configPath: '/tmp/cfg.json',
      idp: null,
      apply: false,
      help: false,
    });
    expect(parseArgs(['--config=/tmp/cfg.json', '--idp', 'github', '--apply'])).toEqual({
      configPath: '/tmp/cfg.json',
      idp: 'github',
      apply: true,
      help: false,
    });
    expect(parseArgs(['--config=/tmp/cfg.json', '--idp=otp'])).toEqual({
      configPath: '/tmp/cfg.json',
      idp: 'otp',
      apply: false,
      help: false,
    });
  });

  it('rejects invalid --idp values', () => {
    expect(() => parseArgs(['--config', '/tmp/cfg.json', '--idp', 'google'])).toThrow(/--idp/);
    expect(() => parseArgs(['--config', '/tmp/cfg.json', '--idp', 'otp,github'])).toThrow(/--idp/);
  });

  it('throws when --config is missing without --help', () => {
    expect(() => parseArgs([])).toThrow(/--config/);
  });

  it('supports --help without --config', () => {
    expect(parseArgs(['--help']).help).toBe(true);
  });
});

describe('cloudflare-access-setup maskEmail', () => {
  it('masks local part and domain without exposing the full email', () => {
    const masked = maskEmail('owner@example.test');
    expect(masked).not.toContain('owner@example.test');
    expect(masked).not.toContain('owner@');
    expect(masked).toContain('***');
    expect(masked).toMatch(/^o\*\*\*@.*\.test$/);
  });
});

describe('cloudflare-access-setup validateConfig', () => {
  it('accepts a valid single-email otp config with default 24h session', () => {
    const cfg = validateConfig(VALID_CONFIG);
    expect(cfg).toEqual({
      idp: 'otp',
      accountId: VALID_CONFIG.accountId,
      hostname: VALID_CONFIG.hostname,
      teamDomain: VALID_CONFIG.teamDomain,
      email: VALID_CONFIG.email,
      githubLogin: null,
      githubClientId: null,
      appName: 'Private passkey grant page',
      sessionDuration: '24h',
    });
  });

  it('accepts a valid single-user github config', () => {
    const cfg = validateConfig(VALID_GITHUB_CONFIG);
    expect(cfg).toEqual({
      idp: 'github',
      accountId: VALID_GITHUB_CONFIG.accountId,
      hostname: VALID_GITHUB_CONFIG.hostname,
      teamDomain: VALID_GITHUB_CONFIG.teamDomain,
      email: VALID_GITHUB_CONFIG.email,
      githubLogin: VALID_GITHUB_CONFIG.githubLogin,
      githubClientId: VALID_GITHUB_CONFIG.githubClientId,
      appName: 'Private passkey grant page',
      sessionDuration: '24h',
    });
  });

  it('refuses mixing otp and github, secret in config, org/team rules, and conflicting --idp override', () => {
    expect(() => validateConfig(VALID_CONFIG, { idpOverride: 'github' })).toThrow(/idp/i);
    expect(() => validateConfig({ ...VALID_CONFIG, githubClientId: 'Iv1.abc' })).toThrow(/github/i);
    expect(() => validateConfig({ ...VALID_CONFIG, githubLogin: 'owner' })).toThrow(/github/i);
    expect(() => validateConfig({ ...VALID_GITHUB_CONFIG, idp: 'both' })).toThrow(/idp/i);
    expect(() => validateConfig({ ...VALID_GITHUB_CONFIG, githubClientSecret: 'NO' })).toThrow(/secret/i);
    expect(() => validateConfig({ ...VALID_GITHUB_CONFIG, client_secret: 'NO' })).toThrow(/secret/i);
    expect(() => validateConfig({ ...VALID_GITHUB_CONFIG, github_organization: 'my-org' })).toThrow(/forbidden/i);
    expect(() => validateConfig({ ...VALID_GITHUB_CONFIG, github_team: 'my-team' })).toThrow(/forbidden/i);
    expect(() => validateConfig({ ...VALID_GITHUB_CONFIG, githubClientId: '' })).toThrow(/githubClientId/i);
    expect(() => validateConfig({ ...VALID_GITHUB_CONFIG, githubLogin: '' })).toThrow(/githubLogin/i);
    expect(() => validateConfig({ ...VALID_GITHUB_CONFIG, githubLogin: 'org/team' })).toThrow(/githubLogin/i);
  });

  it('refuses missing/invalid accountId or hostname', () => {
    expect(() => validateConfig({ ...VALID_CONFIG, accountId: 'REPLACE_ME' })).toThrow(/accountId/i);
    expect(() => validateConfig({ ...VALID_CONFIG, hostname: 'https://grant.example.test' })).toThrow(/hostname/i);
    expect(() => validateConfig({ ...VALID_CONFIG, hostname: '*.example.test' })).toThrow(/wildcard|hostname/i);
  });

  it('refuses multiple emails, wildcards, email domains, everyone, service tokens, and bypass rules', () => {
    const badConfigs = [
      { ...VALID_CONFIG, email: 'a@example.test,b@example.test' },
      { ...VALID_CONFIG, email: 'a@example.test b@example.test' },
      { ...VALID_CONFIG, emails: ['a@example.test', 'b@example.test'] },
      { ...VALID_CONFIG, email: '*@example.test' },
      { ...VALID_CONFIG, email: '@example.test' },
      { ...VALID_CONFIG, email_domain: 'example.test' },
      { ...VALID_CONFIG, rule: { email_domain: { domain: 'example.test' } } },
      { ...VALID_CONFIG, include: [{ everyone: {} }] },
      { ...VALID_CONFIG, email: 'everyone' },
      { ...VALID_CONFIG, service_token: 'abc' },
      { ...VALID_CONFIG, policy: { include: [{ any_valid_service_token: {} }] } },
      { ...VALID_CONFIG, bypass: true },
      { ...VALID_CONFIG, decision: 'bypass' },
      { ...VALID_CONFIG, decision: 'service_auth' },
    ];
    for (const bad of badConfigs) {
      expect(() => validateConfig(bad)).toThrow();
    }
  });

  it('refuses non-24h sessionDuration', () => {
    expect(() => validateConfig({ ...VALID_CONFIG, sessionDuration: '720h' })).toThrow(/24h/);
  });
});

describe('cloudflare-access-setup readApiToken', () => {
  it('reads token from CLOUDFLARE_API_TOKEN env without invoking wrangler', () => {
    let called = false;
    const token = readApiToken({
      env: { CLOUDFLARE_API_TOKEN: '  fake-token-123  ' },
      runCommand: () => {
        called = true;
        return { status: 0, stdout: 'other', stderr: '' };
      },
    });
    expect(token).toBe('fake-token-123');
    expect(called).toBe(false);
  });

  it('falls back to wrangler auth token when env var is absent', () => {
    let capturedArgs = null;
    const token = readApiToken({
      env: {},
      runCommand: (cmd, args) => {
        capturedArgs = [cmd, ...args];
        return { status: 0, stdout: 'fake-wrangler-token\n', stderr: '' };
      },
    });
    expect(token).toBe('fake-wrangler-token');
    expect(capturedArgs).toEqual(['wrangler', 'auth', 'token']);
  });

  it('throws a sanitized error without leaking secrets when no token is available', () => {
    expect(() =>
      readApiToken({
        env: {},
        runCommand: () => ({ status: 1, stdout: 'secret-noise', stderr: 'auth-fail-noise' }),
      }),
    ).toThrow(/Cloudflare API token/);
    try {
      readApiToken({
        env: {},
        runCommand: () => ({ status: 1, stdout: 'DO_NOT_LEAK', stderr: 'ALSO_NO_LEAK' }),
      });
    } catch (err) {
      expect(err.message).not.toContain('DO_NOT_LEAK');
      expect(err.message).not.toContain('ALSO_NO_LEAK');
    }
  });
});

describe('cloudflare-access-setup readGithubClientSecret', () => {
  it('reads secret from env without prompting', async () => {
    let prompted = false;
    const secret = await readGithubClientSecret({
      env: { GITHUB_OAUTH_CLIENT_SECRET: '  gh-secret-env  ' },
      promptFn: async () => {
        prompted = true;
        return 'other';
      },
    });
    expect(secret).toBe('gh-secret-env');
    expect(prompted).toBe(false);
  });

  it('prompts when env is absent and rejects empty input', async () => {
    const secret = await readGithubClientSecret({
      env: {},
      promptFn: async () => 'gh-secret-stdin\n',
    });
    expect(secret).toBe('gh-secret-stdin');

    await expect(
      readGithubClientSecret({
        env: {},
        promptFn: async () => '   ',
      }),
    ).rejects.toThrow(/client secret/i);
  });
});

describe('cloudflare-access-setup buildApplicationPayload', () => {
  it('builds a 24h self_hosted app covering the whole hostname with 1 single-email allow policy and explicit default deny', () => {
    const cfg = validateConfig(VALID_CONFIG);
    const app = buildApplicationPayload(cfg, OTP_IDP_ID);
    expect(app.domain).toBe(cfg.hostname);
    expect(app.type).toBe('self_hosted');
    expect(app.session_duration).toBe('24h');
    expect(app.allowed_idps).toEqual([OTP_IDP_ID]);
    expect(app.options_preflight_bypass).toBe(false);
    expect(app.http_only_cookie_attribute).toBe(true);
    expect(app.same_site_cookie_attribute).toBe('lax');
    expect(app.policies).toHaveLength(2);
    expect(app.policies[0]).toEqual({
      name: 'Allow single owner email',
      precedence: 1,
      decision: 'allow',
      session_duration: '24h',
      include: [{ email: { email: cfg.email } }],
      require: [{ login_method: { id: OTP_IDP_ID } }],
      exclude: [],
    });
    expect(app.policies[1]).toEqual({
      name: 'Default deny',
      precedence: 2,
      decision: 'deny',
      include: [{ everyone: {} }],
      exclude: [],
      require: [],
    });
  });
});

describe('cloudflare-access-setup runSetup', () => {
  it('defaults to dry-run: makes no API calls and logs no secrets or full email', async () => {
    const logs = [];
    let fetchCalled = false;
    const result = await runSetup({
      config: VALID_CONFIG,
      apply: false,
      token: 'SECRET-TOKEN-VALUE',
      log: (line) => logs.push(line),
      fetchFn: async () => {
        fetchCalled = true;
        throw new Error('should not fetch in dry-run');
      },
    });
    expect(fetchCalled).toBe(false);
    expect(result.mode).toBe('dry-run');
    expect(result.actions.length).toBeGreaterThanOrEqual(4);
    const output = logs.join('\n');
    expect(output).toContain('DRY RUN');
    expect(output).toContain('onetimepin');
    expect(output).toContain('24h');
    expect(output).not.toContain('SECRET-TOKEN-VALUE');
    expect(output).not.toContain(VALID_CONFIG.email);
  });

  it('apply creates OTP IdP and Access app when neither exists, logging only names/ids and masked email', async () => {
    const calls = [];
    const logs = [];
    const fetchFn = async (url, init = {}) => {
      calls.push({ url, method: init.method ?? 'GET', headers: init.headers, body: init.body ? JSON.parse(init.body) : null });
      if (url.endsWith('/access/identity_providers') && (init.method ?? 'GET') === 'GET') {
        return jsonResponse({ success: true, result: [] });
      }
      if (url.endsWith('/access/identity_providers') && init.method === 'POST') {
        return jsonResponse({ success: true, result: { id: OTP_IDP_ID, name: 'One-time PIN', type: 'onetimepin' } });
      }
      if (url.endsWith('/access/apps') && (init.method ?? 'GET') === 'GET') {
        return jsonResponse({ success: true, result: [] });
      }
      if (url.endsWith('/access/apps') && init.method === 'POST') {
        return jsonResponse({ success: true, result: { id: APP_ID, name: 'Private passkey grant page', domain: VALID_CONFIG.hostname } });
      }
      throw new Error(`unexpected call: ${init.method} ${url}`);
    };

    const result = await runSetup({
      config: VALID_CONFIG,
      apply: true,
      token: 'SECRET-TOKEN-VALUE',
      fetchFn,
      log: (line) => logs.push(line),
    });

    expect(result.mode).toBe('apply');
    expect(result.idp.action).toBe('created');
    expect(result.idp.id).toBe(OTP_IDP_ID);
    expect(result.app.action).toBe('created');
    expect(result.app.id).toBe(APP_ID);
    expect(calls).toHaveLength(4);
    for (const c of calls) {
      expect(c.headers.Authorization).toBe('Bearer SECRET-TOKEN-VALUE');
    }
    expect(calls[1].body).toEqual({ name: 'One-time PIN', type: 'onetimepin', config: {} });
    expect(calls[3].body.session_duration).toBe('24h');
    const output = logs.join('\n');
    expect(output).toContain(OTP_IDP_ID);
    expect(output).toContain(APP_ID);
    expect(output).not.toContain('SECRET-TOKEN-VALUE');
    expect(output).not.toContain(VALID_CONFIG.email);
  });

  it('apply is idempotent: reuses existing OTP IdP and leaves matching app unchanged', async () => {
    const cfg = validateConfig(VALID_CONFIG);
    const desiredApp = { id: APP_ID, ...buildApplicationPayload(cfg, OTP_IDP_ID) };
    const calls = [];
    const fetchFn = async (url, init = {}) => {
      calls.push({ url, method: init.method ?? 'GET' });
      if (url.endsWith('/access/identity_providers') && (init.method ?? 'GET') === 'GET') {
        return jsonResponse({ success: true, result: [{ id: OTP_IDP_ID, name: 'One-time PIN', type: 'onetimepin' }] });
      }
      if (url.endsWith('/access/apps') && (init.method ?? 'GET') === 'GET') {
        return jsonResponse({ success: true, result: [desiredApp] });
      }
      throw new Error(`unexpected mutation: ${init.method} ${url}`);
    };

    const result = await runSetup({
      config: VALID_CONFIG,
      apply: true,
      token: 'SECRET-TOKEN-VALUE',
      fetchFn,
      log: () => {},
    });

    expect(result.idp.action).toBe('found');
    expect(result.app.action).toBe('unchanged');
    expect(calls).toHaveLength(2);
  });

  it('apply updates an existing app via PUT when settings drift', async () => {
    const calls = [];
    const fetchFn = async (url, init = {}) => {
      calls.push({ url, method: init.method ?? 'GET', body: init.body ? JSON.parse(init.body) : null });
      if (url.endsWith('/access/identity_providers') && (init.method ?? 'GET') === 'GET') {
        return jsonResponse({ success: true, result: [{ id: OTP_IDP_ID, name: 'One-time PIN', type: 'onetimepin' }] });
      }
      if (url.endsWith('/access/apps') && (init.method ?? 'GET') === 'GET') {
        return jsonResponse({
          success: true,
          result: [{ id: APP_ID, name: 'Private passkey grant page', domain: VALID_CONFIG.hostname, session_duration: '720h', policies: [] }],
        });
      }
      if (url.endsWith(`/access/apps/${APP_ID}`) && init.method === 'PUT') {
        return jsonResponse({ success: true, result: { id: APP_ID, name: 'Private passkey grant page', domain: VALID_CONFIG.hostname } });
      }
      throw new Error(`unexpected call: ${init.method} ${url}`);
    };

    const result = await runSetup({
      config: VALID_CONFIG,
      apply: true,
      token: 'SECRET-TOKEN-VALUE',
      fetchFn,
      log: () => {},
    });

    expect(result.idp.action).toBe('found');
    expect(result.app.action).toBe('updated');
    expect(calls[2].method).toBe('PUT');
    expect(calls[2].body.session_duration).toBe('24h');
  });

  it('apply fails cleanly without leaking token on Cloudflare API error', async () => {
    const fetchFn = async () =>
      jsonResponse({ success: false, errors: [{ code: 10000, message: 'Authentication error' }] }, 403);

    await expect(
      runSetup({
        config: VALID_CONFIG,
        apply: true,
        token: 'SECRET-TOKEN-VALUE',
        fetchFn,
        log: () => {},
      }),
    ).rejects.toThrow(/Cloudflare API GET.*403/);
  });

  it('github dry-run plans GitHub IdP creation without requiring client secret', async () => {
    const logs = [];
    const result = await runSetup({
      config: VALID_GITHUB_CONFIG,
      apply: false,
      log: (line) => logs.push(line),
      fetchFn: async () => {
        throw new Error('should not fetch in dry-run');
      },
    });
    expect(result.mode).toBe('dry-run');
    expect(result.config.idp).toBe('github');
    const output = logs.join('\n');
    expect(output).toContain('type="github"');
    expect(output).toContain(VALID_GITHUB_CONFIG.githubLogin);
    expect(output).not.toContain(VALID_GITHUB_CONFIG.email);
  });

  it('github apply creates GitHub IdP using injected secret and never logs the secret or full email', async () => {
    const calls = [];
    const logs = [];
    const fetchFn = async (url, init = {}) => {
      calls.push({ url, method: init.method ?? 'GET', body: init.body ? JSON.parse(init.body) : null });
      if (url.endsWith('/access/identity_providers') && (init.method ?? 'GET') === 'GET') {
        return jsonResponse({ success: true, result: [] });
      }
      if (url.endsWith('/access/identity_providers') && init.method === 'POST') {
        return jsonResponse({ success: true, result: { id: GITHUB_IDP_ID, name: 'GitHub', type: 'github' } });
      }
      if (url.endsWith('/access/apps') && (init.method ?? 'GET') === 'GET') {
        return jsonResponse({ success: true, result: [] });
      }
      if (url.endsWith('/access/apps') && init.method === 'POST') {
        return jsonResponse({ success: true, result: { id: APP_ID, name: 'Private passkey grant page', domain: VALID_GITHUB_CONFIG.hostname } });
      }
      throw new Error(`unexpected call: ${init.method} ${url}`);
    };

    const result = await runSetup({
      config: VALID_GITHUB_CONFIG,
      apply: true,
      token: 'SECRET-TOKEN-VALUE',
      getGithubClientSecret: async () => 'GH-OAUTH-SECRET-VALUE',
      fetchFn,
      log: (line) => logs.push(line),
    });

    expect(result.idp.action).toBe('created');
    expect(result.idp.id).toBe(GITHUB_IDP_ID);
    expect(calls[1].body).toEqual({
      name: 'GitHub',
      type: 'github',
      config: {
        client_id: VALID_GITHUB_CONFIG.githubClientId,
        client_secret: 'GH-OAUTH-SECRET-VALUE',
      },
    });
    expect(calls[3].body.allowed_idps).toEqual([GITHUB_IDP_ID]);
    expect(calls[3].body.policies[0].require).toEqual([{ login_method: { id: GITHUB_IDP_ID } }]);
    const output = logs.join('\n');
    expect(output).not.toContain('GH-OAUTH-SECRET-VALUE');
    expect(output).not.toContain('SECRET-TOKEN-VALUE');
    expect(output).not.toContain(VALID_GITHUB_CONFIG.email);
  });

  it('github apply reuses existing GitHub IdP without requesting the client secret', async () => {
    let secretRequested = false;
    const fetchFn = async (url, init = {}) => {
      if (url.endsWith('/access/identity_providers') && (init.method ?? 'GET') === 'GET') {
        return jsonResponse({ success: true, result: [{ id: GITHUB_IDP_ID, name: 'GitHub', type: 'github' }] });
      }
      if (url.endsWith('/access/apps') && (init.method ?? 'GET') === 'GET') {
        return jsonResponse({ success: true, result: [] });
      }
      if (url.endsWith('/access/apps') && init.method === 'POST') {
        return jsonResponse({ success: true, result: { id: APP_ID, name: 'Private passkey grant page', domain: VALID_GITHUB_CONFIG.hostname } });
      }
      throw new Error(`unexpected call: ${init.method} ${url}`);
    };

    const result = await runSetup({
      config: VALID_GITHUB_CONFIG,
      apply: true,
      token: 'SECRET-TOKEN-VALUE',
      getGithubClientSecret: async () => {
        secretRequested = true;
        return 'SHOULD-NOT-BE-CALLED';
      },
      fetchFn,
      log: () => {},
    });

    expect(result.idp.action).toBe('found');
    expect(secretRequested).toBe(false);
  });
});
