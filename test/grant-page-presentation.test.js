import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { createApp } from '../grant-page-src/grant.js';
import { makeDocument, GRANT_IDS } from './fixtures/fake-dom.js';

const read = name => readFileSync(new URL(`../grant-page-src/${name}`, import.meta.url), 'utf8');
// Exact policies from the pre-redesign pages. CSP URLs are permissions, not asset requests.
const policies = {
  'index.html': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src https://api.github.com https://grant.jamesmiller.blog; base-uri 'none'; form-action 'none'",
  'register.html': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src https://api.github.com; base-uri 'none'; form-action 'none'",
};
const contracts = [
  ['index.html', 'grant.js', ['status', 'list', 'exp', 'sign', 'output', 'signed', 'out', 'copy']],
  ['register.html', 'register.js', ['status', 'register', 'output', 'out', 'copy']],
];

describe('grant page presentation safety contract', () => {
  it.each(contracts)('%s preserves CSP and loads only local assets', (htmlFile, script) => {
    const html = read(htmlFile);
    const metas = [...html.matchAll(/<meta\b[^>]*http-equiv="Content-Security-Policy"[^>]*>/gi)];
    expect(metas).toHaveLength(1);
    expect(metas[0][0]).toBe(`<meta http-equiv="Content-Security-Policy" content="${policies[htmlFile]}">`);
    const withoutPolicy = html.replace(metas[0][0], '');
    expect(withoutPolicy).not.toMatch(/https?:\/\//i);
    expect(html).not.toMatch(/<style\b|\sstyle\s*=|\son[a-z]+\s*=/i);
    const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
    expect(scripts).toHaveLength(1);
    expect(scripts[0][1].trim()).toBe(`type="module" src="${script}"`);
    expect(scripts[0][2].trim()).toBe('');
    for (const asset of html.matchAll(/\b(?:src|href)="([^"]*)"/gi)) {
      expect(asset[1]).toMatch(/^[a-z][a-z0-9.-]*\.(?:js|css)$/i);
    }
  });

  it.each(contracts)('%s retains every script lookup and control contract', (htmlFile, script, baselineIds) => {
    const html = read(htmlFile);
    const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]);
    expect(new Set(ids).size).toBe(ids.length);
    const lookups = [...read(script).matchAll(/\$\('([^']+)'\)/g)].map(m => m[1]);
    for (const id of new Set([...baselineIds, ...lookups])) expect(ids).toContain(id);
    expect(html).toMatch(/<p\b[^>]*id="status"[^>]*role="status"/);
    for (const id of ['copy', htmlFile === 'index.html' ? 'sign' : 'register']) {
      expect(html).toMatch(new RegExp(`<button\\b[^>]*id="${id}"[^>]*type="button"`));
    }
    expect(html).toMatch(/<textarea\b[^>]*id="out"[^>]*readonly[^>]*aria-label="[^"]+"/);
    expect(html).toMatch(/<section\b[^>]*id="output"[^>]*hidden/);
    expect(html).not.toMatch(/<form\b|\baction\s*=/i);
    if (htmlFile === 'index.html') expect(html).toMatch(/<button\b[^>]*id="sign"[^>]*hidden/);
  });

  it('preserves legacy and entries/exp/return query names', () => {
    const js = read('grant.js');
    expect(js).toContain("getAll('pr')");
    for (const query of ['entries', 'exp', 'return']) expect(js).toContain(`get('${query}')`);
    // Behaviour for both query modes is exercised by the unchanged grant-flow/page tests.
  });

  it('labels check results without changing their text or approval eligibility', async () => {
    const document = makeDocument(GRANT_IDS);
    const results = ['success', 'failure', 'timed_out', 'cancelled', 'action_required', 'startup_failure', 'stale', 'neutral', 'skipped', 'in_progress'];
    const app = createApp({
      document,
      config: { origin: 'https://grants.example', rpId: 'grants.example', allowedRepos: ['owner/repo'], apiBase: 'https://api.github.com' },
      location: { origin: 'https://grants.example', search: '?pr=owner/repo%231' },
      credentials: {},
      fetch: async url => ({ ok: true, json: async () => url.includes('/files')
        ? []
        : url.includes('/contents/.sdlc/protected-paths')
          ? { encoding: 'base64', content: Buffer.from('.github/workflows/**\n.sdlc/**\nbin/grant-valid.mjs\n', 'utf8').toString('base64') }
          : url.includes('check-runs')
            ? { check_runs: results.map(result => ({ name: 'CI', conclusion: result })) }
            : { title: 'Review this change', state: 'open', head: { sha: 'a'.repeat(40) } } }),
    });
    await app.start();
    const checks = document.byId.list.children[0].children.at(-1).children;
    expect(checks.map(li => li.textContent)).toEqual(results.map(result => `CI: ${result}`));
    expect(checks.map(li => li.className)).toEqual(['check-pass', ...Array(6).fill('check-error'), '', '', '']);
    expect(document.byId.sign.hidden).toBe(false);
    expect(app.state.items[0].refused).toBe(null);
  });

  it('meets WCAG AA text contrast in both token sets', () => {
    const css = read('style.css');
    const themes = [...css.matchAll(/:root\s*\{([^}]+)\}/g)];
    expect(themes).toHaveLength(2);
    const luminance = hex => {
      const rgb = hex.match(/[a-f0-9]{2}/gi).map(n => parseInt(n, 16) / 255);
      const linear = rgb.map(n => n <= .04045 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4);
      return linear[0] * .2126 + linear[1] * .7152 + linear[2] * .0722;
    };
    for (const theme of themes) {
      const tokens = Object.fromEntries([...theme[1].matchAll(/--([\w-]+):\s*(#[a-f0-9]{6})/gi)].map(m => [m[1], m[2]]));
      for (const [foreground, background] of [
        ['text', 'background'], ['text', 'surface'], ['text', 'surface-low'],
        ['muted', 'surface'], ['muted', 'background'], ['muted', 'surface-low'],
        ['primary', 'surface'], ['primary', 'surface-low'], ['on-primary', 'primary'],
        ['on-primary', 'primary-hover'], ['error', 'surface'], ['error', 'error-surface'],
      ]) {
        const values = [luminance(tokens[foreground]), luminance(tokens[background])].sort((a, b) => b - a);
        expect((values[0] + .05) / (values[1] + .05), `${foreground}/${background}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('defines explicit light and dark schemes with system fonts and no network assets', () => {
    const css = read('style.css');
    expect(css).toMatch(/:root\s*\{[^}]*color-scheme:\s*light\s*;/);
    expect(css).toMatch(/@media\s*\(prefers-color-scheme:\s*dark\)\s*\{\s*:root\s*\{[^}]*color-scheme:\s*dark\s*;/);
    expect(css).toContain('system-ui');
    expect(css).not.toMatch(/@import|url\s*\(/i);
    expect(css).toMatch(/:focus-visible/);
    expect(css).toMatch(/\[hidden\]\s*\{\s*display:\s*none\s*!important/);
  });
});
