#!/usr/bin/env node
// Idempotent Cloudflare Access setup for the private grant page.
// Supports --idp otp (One-time PIN, single email) or --idp github (GitHub OAuth, single user).
// Default mode is DRY RUN (prints planned API calls, never secrets or full emails).
// Pass --apply to execute API calls. Reads tokens/secrets in-process only.

import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const CF_API_BASE = 'https://api.cloudflare.com/client/v4';
const DEFAULT_APP_NAME = 'Private passkey grant page';
const DEFAULT_SESSION_DURATION = '24h';
const VALID_IDPS = new Set(['otp', 'github']);
const SINGLE_EMAIL_RE =
  /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?\.[A-Za-z]{2,}$/;
const ACCOUNT_ID_RE = /^[a-f0-9]{32}$/i;
const HOSTNAME_RE =
  /^(?!-)(?:[a-z0-9-]{1,63}\.)+[a-z]{2,63}$/i;
const GITHUB_LOGIN_RE =
  /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;

const FORBIDDEN_KEYS = new Set([
  'email_domain',
  'emaildomain',
  'everyone',
  'service_token',
  'servicetoken',
  'any_valid_service_token',
  'service_auth',
  'bypass',
  'non_identity',
  'wildcard',
  'include',
  'exclude',
  'require',
  'policies',
  'policy',
  'rule',
  'rules',
  'github_organization',
  'githuborganization',
  'github_team',
  'githubteam',
  'organization',
  'team',
]);

const SECRET_KEYS = new Set([
  'githubclientsecret',
  'github_client_secret',
  'clientsecret',
  'client_secret',
  'secret',
]);

const FORBIDDEN_VALUES = new Set([
  'everyone',
  'bypass',
  'service_auth',
  'service_token',
  'any_valid_service_token',
  'non_identity',
  'email_domain',
]);

export function parseArgs(argv) {
  let configPath = null;
  let idp = null;
  let apply = false;
  let help = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      help = true;
    } else if (arg === '--apply') {
      apply = true;
    } else if (arg === '--config') {
      const next = argv[i + 1];
      if (!next || next.startsWith('-')) {
        throw new Error('Missing file path for --config');
      }
      configPath = next;
      i += 1;
    } else if (arg.startsWith('--config=')) {
      const value = arg.slice('--config='.length);
      if (!value) throw new Error('Missing file path for --config');
      configPath = value;
    } else if (arg === '--idp') {
      const next = argv[i + 1];
      if (!next || !VALID_IDPS.has(next.toLowerCase())) {
        throw new Error('Invalid --idp value: must be "otp" or "github"');
      }
      idp = next.toLowerCase();
      i += 1;
    } else if (arg.startsWith('--idp=')) {
      const value = arg.slice('--idp='.length).toLowerCase();
      if (!VALID_IDPS.has(value)) {
        throw new Error('Invalid --idp value: must be "otp" or "github"');
      }
      idp = value;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (!help && !configPath) {
    throw new Error('Missing required --config <path> argument');
  }

  return { configPath, idp, apply, help };
}

export function maskEmail(email) {
  const [local, domain] = String(email ?? '').split('@');
  if (!local || !domain) return '***';
  const dot = domain.lastIndexOf('.');
  const tld = dot > 0 ? domain.slice(dot) : '';
  return `${local[0]}***@***${tld}`;
}

function scanForbidden(node, path = 'config') {
  if (Array.isArray(node)) {
    node.forEach((item, index) => scanForbidden(item, `${path}[${index}]`));
    return;
  }
  if (typeof node === 'string') {
    const trimmed = node.trim();
    if (trimmed.includes('*')) {
      throw new Error(`Wildcard is not allowed at ${path}`);
    }
    if (FORBIDDEN_VALUES.has(trimmed.toLowerCase())) {
      throw new Error(`Forbidden rule value "${trimmed}" is not allowed at ${path}`);
    }
    return;
  }
  if (!node || typeof node !== 'object') return;

  for (const [key, value] of Object.entries(node)) {
    const lower = key.toLowerCase();
    if (SECRET_KEYS.has(lower)) {
      throw new Error(
        `Secret field "${key}" is not allowed in the config file; pass secrets via env or stdin prompt at --apply time`,
      );
    }
    if (FORBIDDEN_KEYS.has(lower)) {
      throw new Error(`Forbidden config field "${key}" is not allowed at ${path}`);
    }
    if (lower === 'decision' && typeof value === 'string' && value.toLowerCase() !== 'allow') {
      throw new Error(`Forbidden decision "${value}" is not allowed at ${path}`);
    }
    if (lower === 'emails') {
      throw new Error('Use a single "email" field; multiple emails are not allowed');
    }
    scanForbidden(value, `${path}.${key}`);
  }
}

export function validateConfig(raw, { idpOverride = null } = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Config must be a JSON object');
  }

  scanForbidden(raw);

  const rawIdp = typeof raw.idp === 'string' ? raw.idp.trim().toLowerCase() : null;
  if (rawIdp !== null && !VALID_IDPS.has(rawIdp)) {
    throw new Error('idp must be exactly "otp" or "github"');
  }
  if (idpOverride !== null && !VALID_IDPS.has(idpOverride)) {
    throw new Error('idp override must be exactly "otp" or "github"');
  }
  if (rawIdp && idpOverride && rawIdp !== idpOverride) {
    throw new Error(`Conflicting idp: config specifies "${rawIdp}" but --idp specifies "${idpOverride}"`);
  }
  const idp = idpOverride ?? rawIdp ?? 'otp';

  const accountId = typeof raw.accountId === 'string' ? raw.accountId.trim() : '';
  if (!ACCOUNT_ID_RE.test(accountId)) {
    throw new Error('accountId must be a 32-character hexadecimal Cloudflare account ID');
  }

  const hostname = typeof raw.hostname === 'string' ? raw.hostname.trim().toLowerCase() : '';
  if (!HOSTNAME_RE.test(hostname)) {
    throw new Error('hostname must be a bare DNS hostname without protocol, path, or wildcard');
  }

  const email = typeof raw.email === 'string' ? raw.email.trim() : '';
  if (
    !email ||
    email.startsWith('@') ||
    /[\s,;*]/.test(email) ||
    !SINGLE_EMAIL_RE.test(email)
  ) {
    throw new Error('email must contain exactly one valid email address (no wildcards or domains)');
  }

  let githubLogin = null;
  let githubClientId = null;
  if (idp === 'otp') {
    if (raw.githubLogin !== undefined || raw.githubClientId !== undefined) {
      throw new Error('Cannot mix GitHub fields with idp="otp"; choose either otp or github');
    }
  } else {
    githubClientId = typeof raw.githubClientId === 'string' ? raw.githubClientId.trim() : '';
    if (!githubClientId || /\s/.test(githubClientId) || githubClientId.includes('REPLACE_')) {
      throw new Error('githubClientId is required for idp="github"');
    }
    githubLogin = typeof raw.githubLogin === 'string' ? raw.githubLogin.trim() : '';
    if (!githubLogin || !GITHUB_LOGIN_RE.test(githubLogin)) {
      throw new Error('githubLogin must be a single valid GitHub username for idp="github"');
    }
  }

  const teamDomain =
    typeof raw.teamDomain === 'string' && raw.teamDomain.trim()
      ? raw.teamDomain.trim().toLowerCase()
      : null;
  if (teamDomain && !/^[a-z0-9-]+\.cloudflareaccess\.com$/.test(teamDomain)) {
    throw new Error('teamDomain must match <team-name>.cloudflareaccess.com');
  }

  const sessionDuration = raw.sessionDuration ?? DEFAULT_SESSION_DURATION;
  if (sessionDuration !== DEFAULT_SESSION_DURATION) {
    throw new Error('sessionDuration must be "24h"');
  }

  const appName =
    typeof raw.appName === 'string' && raw.appName.trim()
      ? raw.appName.trim()
      : DEFAULT_APP_NAME;

  return {
    idp,
    accountId,
    hostname,
    teamDomain,
    email,
    githubLogin,
    githubClientId,
    appName,
    sessionDuration,
  };
}

function defaultRunCommand(cmd, args) {
  const result = spawnSync(cmd, args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return {
    status: result.error ? 1 : (result.status ?? 1),
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  };
}

export function readApiToken({ env = process.env, runCommand = defaultRunCommand } = {}) {
  const envToken = typeof env.CLOUDFLARE_API_TOKEN === 'string' ? env.CLOUDFLARE_API_TOKEN.trim() : '';
  if (envToken) return envToken;

  const result = runCommand('wrangler', ['auth', 'token']);
  const token = typeof result.stdout === 'string' ? result.stdout.trim() : '';
  if (result.status !== 0 || !token) {
    throw new Error(
      'Unable to read Cloudflare API token from CLOUDFLARE_API_TOKEN or `wrangler auth token`',
    );
  }
  return token;
}

async function defaultPromptSecret(promptText) {
  return new Promise((resolvePromise, rejectPromise) => {
    const stdin = process.stdin;
    const stdout = process.stdout;
    stdout.write(promptText);
    const wasRaw = stdin.isTTY && stdin.isRaw;
    if (stdin.isTTY) stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    let buffer = '';

    const cleanup = () => {
      stdin.removeListener('data', onData);
      if (stdin.isTTY) stdin.setRawMode(Boolean(wasRaw));
      stdin.pause();
    };

    const onData = (chunk) => {
      for (const ch of chunk) {
        if (ch === '\n' || ch === '\r' || ch === '\u0004') {
          stdout.write('\n');
          cleanup();
          resolvePromise(buffer);
          return;
        }
        if (ch === '\u0003') {
          stdout.write('\n');
          cleanup();
          rejectPromise(new Error('Aborted secret input'));
          return;
        }
        if (ch === '\u007f' || ch === '\b') {
          buffer = buffer.slice(0, -1);
        } else {
          buffer += ch;
        }
      }
    };

    stdin.on('data', onData);
  });
}

export async function readGithubClientSecret({
  env = process.env,
  promptFn = defaultPromptSecret,
} = {}) {
  const fromEnv =
    typeof env.GITHUB_OAUTH_CLIENT_SECRET === 'string' && env.GITHUB_OAUTH_CLIENT_SECRET.trim()
      ? env.GITHUB_OAUTH_CLIENT_SECRET.trim()
      : typeof env.CLOUDFLARE_GITHUB_CLIENT_SECRET === 'string' &&
          env.CLOUDFLARE_GITHUB_CLIENT_SECRET.trim()
        ? env.CLOUDFLARE_GITHUB_CLIENT_SECRET.trim()
        : '';
  if (fromEnv) return fromEnv;

  const prompted = String((await promptFn('GitHub OAuth client secret (hidden): ')) ?? '').trim();
  if (!prompted) {
    throw new Error('GitHub OAuth client secret is required to create the GitHub IdP');
  }
  return prompted;
}

export function buildApplicationPayload(cfg, idpId) {
  const isGithub = cfg.idp === 'github';
  return {
    name: cfg.appName,
    domain: cfg.hostname,
    type: 'self_hosted',
    session_duration: '24h',
    allowed_idps: [idpId],
    auto_redirect_to_identity: true,
    app_launcher_visible: false,
    http_only_cookie_attribute: true,
    same_site_cookie_attribute: 'lax',
    options_preflight_bypass: false,
    policies: [
      {
        name: isGithub
          ? `Allow GitHub user ${cfg.githubLogin}`
          : 'Allow single owner email',
        precedence: 1,
        decision: 'allow',
        session_duration: '24h',
        include: [{ email: { email: cfg.email } }],
        require: [{ login_method: { id: idpId } }],
        exclude: [],
      },
      {
        name: 'Default deny',
        precedence: 2,
        decision: 'deny',
        include: [{ everyone: {} }],
        exclude: [],
        require: [],
      },
    ],
  };
}

function samePolicyList(existing = [], desired = []) {
  if (!Array.isArray(existing) || existing.length !== desired.length) return false;
  const sortKey = (p) => Number(p?.precedence ?? 0);
  const a = [...existing].sort((x, y) => sortKey(x) - sortKey(y));
  const b = [...desired].sort((x, y) => sortKey(x) - sortKey(y));
  return a.every((item, index) => {
    const want = b[index];
    return (
      item?.name === want.name &&
      item?.decision === want.decision &&
      Number(item?.precedence ?? 0) === want.precedence &&
      (want.session_duration ? item?.session_duration === want.session_duration : true) &&
      JSON.stringify(item?.include ?? []) === JSON.stringify(want.include) &&
      JSON.stringify(item?.require ?? []) === JSON.stringify(want.require) &&
      JSON.stringify(item?.exclude ?? []) === JSON.stringify(want.exclude)
    );
  });
}

function appMatchesDesired(existing, desired) {
  if (!existing) return false;
  return (
    existing.name === desired.name &&
    existing.domain === desired.domain &&
    existing.type === desired.type &&
    existing.session_duration === desired.session_duration &&
    existing.auto_redirect_to_identity === desired.auto_redirect_to_identity &&
    existing.app_launcher_visible === desired.app_launcher_visible &&
    existing.http_only_cookie_attribute === desired.http_only_cookie_attribute &&
    existing.same_site_cookie_attribute === desired.same_site_cookie_attribute &&
    existing.options_preflight_bypass === desired.options_preflight_bypass &&
    JSON.stringify(existing.allowed_idps ?? []) === JSON.stringify(desired.allowed_idps) &&
    samePolicyList(existing.policies, desired.policies)
  );
}

async function cfRequest({ fetchFn, token, method, path, body }) {
  const headers = {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  };
  const response = await fetchFn(`${CF_API_BASE}${path}`, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  if (!response.ok || !data?.success) {
    const codes = Array.isArray(data?.errors)
      ? data.errors.map((e) => e?.code).filter(Boolean).join(',')
      : '';
    const suffix = codes ? ` (codes: ${codes})` : '';
    throw new Error(`Cloudflare API ${method} ${path} failed with HTTP ${response.status}${suffix}`);
  }
  return data.result;
}

export async function runSetup({
  config,
  idpOverride = null,
  apply = false,
  fetchFn = globalThis.fetch,
  token,
  getGithubClientSecret = readGithubClientSecret,
  log = console.log,
}) {
  const cfg = validateConfig(config, { idpOverride });
  const emailMasked = maskEmail(cfg.email);
  const cfIdpType = cfg.idp === 'github' ? 'github' : 'onetimepin';
  const cfIdpName = cfg.idp === 'github' ? 'GitHub' : 'One-time PIN';
  const idpPath = `/accounts/${cfg.accountId}/access/identity_providers`;
  const appsPath = `/accounts/${cfg.accountId}/access/apps`;

  if (!apply) {
    const idpCreatePlan =
      cfg.idp === 'github'
        ? `POST ${idpPath} if absent (name="GitHub", type="github", client_id="${cfg.githubClientId}", client_secret=<env/stdin at --apply>)`
        : `POST ${idpPath} if absent (name="One-time PIN", type="onetimepin", config={})`;
    const actions = [
      `GET ${idpPath} (check for existing type="${cfIdpType}" IdP)`,
      idpCreatePlan,
      `GET ${appsPath} (check for existing app with domain="${cfg.hostname}")`,
      `POST ${appsPath} (or PUT ${appsPath}/{app_id} if drifted): self_hosted app "${cfg.appName}", domain="${cfg.hostname}", whole hostname (page + relay paths), session_duration="24h", allowed_idps=[${cfIdpType}_id], 1 allow policy for ${emailMasked}${cfg.githubLogin ? ` (GitHub login: ${cfg.githubLogin})` : ''} + explicit default deny`,
    ];
    log('DRY RUN — no API calls made. Pass --apply to execute.');
    log(`IdP mode: ${cfg.idp} (type="${cfIdpType}")`);
    log(`Target hostname: ${cfg.hostname}`);
    log(`Account ID: ${cfg.accountId}`);
    if (cfg.githubLogin) log(`GitHub login: ${cfg.githubLogin}`);
    log(`Owner email (masked): ${emailMasked}`);
    log(`Session duration: ${cfg.sessionDuration}`);
    for (const action of actions) {
      log(`PLANNED: ${action}`);
    }
    return {
      mode: 'dry-run',
      actions,
      config: {
        idp: cfg.idp,
        accountId: cfg.accountId,
        hostname: cfg.hostname,
        githubLogin: cfg.githubLogin,
        emailMasked,
        sessionDuration: cfg.sessionDuration,
      },
    };
  }

  if (!token || typeof token !== 'string') {
    throw new Error('Missing Cloudflare API token for --apply');
  }

  const actions = [];
  const idps = await cfRequest({ fetchFn, token, method: 'GET', path: idpPath });
  let idpRecord = (Array.isArray(idps) ? idps : []).find((item) => item?.type === cfIdpType);
  let idpAction = 'found';
  if (!idpRecord) {
    const idpBody =
      cfg.idp === 'github'
        ? {
            name: cfIdpName,
            type: cfIdpType,
            config: {
              client_id: cfg.githubClientId,
              client_secret: await getGithubClientSecret(),
            },
          }
        : { name: cfIdpName, type: cfIdpType, config: {} };
    idpRecord = await cfRequest({
      fetchFn,
      token,
      method: 'POST',
      path: idpPath,
      body: idpBody,
    });
    idpAction = 'created';
  }
  log(`IdP ${idpAction}: ${idpRecord.name} (${idpRecord.id})`);
  actions.push(`idp:${idpAction}:${idpRecord.id}`);

  const apps = await cfRequest({ fetchFn, token, method: 'GET', path: appsPath });
  const existingApp = (Array.isArray(apps) ? apps : []).find((item) => item?.domain === cfg.hostname);
  const desiredPayload = buildApplicationPayload(cfg, idpRecord.id);
  let appResult;
  let appAction;

  if (!existingApp) {
    appResult = await cfRequest({
      fetchFn,
      token,
      method: 'POST',
      path: appsPath,
      body: desiredPayload,
    });
    appAction = 'created';
  } else if (appMatchesDesired(existingApp, desiredPayload)) {
    appResult = existingApp;
    appAction = 'unchanged';
  } else {
    appResult = await cfRequest({
      fetchFn,
      token,
      method: 'PUT',
      path: `${appsPath}/${existingApp.id}`,
      body: desiredPayload,
    });
    appAction = 'updated';
  }

  log(`App ${appAction}: ${appResult.name} (${appResult.id}) for ${emailMasked}`);
  actions.push(`app:${appAction}:${appResult.id}`);

  return {
    mode: 'apply',
    idp: { id: idpRecord.id, name: idpRecord.name, action: idpAction },
    app: { id: appResult.id, name: appResult.name, action: appAction },
    actions,
  };
}

function usage() {
  console.log(
    'Usage: node scripts/cloudflare-access-setup.mjs --config <path> [--idp otp|github] [--apply]\n' +
      'Default is DRY RUN. Never prints secrets or full email addresses.',
  );
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    usage();
    return;
  }
  const config = JSON.parse(readFileSync(args.configPath, 'utf8'));
  const token = args.apply ? readApiToken() : undefined;
  await runSetup({ config, idpOverride: args.idp, apply: args.apply, token });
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
