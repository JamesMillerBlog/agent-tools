// Admin bundle contract: apply only to frozen scratch fixtures, never the live tree.
// After landing, assert the live policy too; fixture patch checks remain stable.
import { describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { parseDocument } from 'yaml';

const root = resolve(import.meta.dirname, '..');
const fixtures = join(root, 'test/fixtures/merge-queue');
const bundle = join(root, 'patches/merge-queue');
const files = ['.mergify.yml', '.sdlc/protected-paths', 'docs/merge-queue.md'];
const required = {
  'agent-tools': ['sdlc / gate', 'test', 'GitGuardian Security Checks', 'sdlc / grant-valid'],
  blog: ['sdlc / gate', 'Dependency Audit', 'Secret Scan', 'GitGuardian Security Checks', 'sdlc / grant-valid'],
};
const draft = { 'agent-tools': ['test'], blog: ['Dependency Audit', 'Secret Scan'] };
const read = path => readFileSync(path, 'utf8');
function yaml(path) {
  const doc = parseDocument(read(path), { uniqueKeys: true });
  expect(doc.errors).toEqual([]);
  return doc.toJS();
}
function assertPolicy(dir, repo) {
  const config = yaml(join(dir, '.mergify.yml'));
  const reference = JSON.parse(read(join(fixtures, 'documented-keys.json')));
  // Offline validation against the documented current key list and scalar contracts.
  expect(Object.keys(config).sort()).toEqual(reference.topLevel.sort());
  expect(Object.keys(config.merge_queue).sort()).toEqual(reference.mergeQueue.sort());
  expect(config.merge_queue).toEqual({ max_parallel_checks: 1 });
  expect(config.queue_rules).toHaveLength(1);
  const queue = config.queue_rules[0];
  expect(Object.keys(queue).sort()).toEqual(reference.queueRule.sort());
  expect(queue.name).toBe('default');
  expect(queue.batch_size).toBe(1);
  expect(queue.merge_method).toBe('squash');
  expect(queue.queue_branch_prefix).toBe('mergify/merge-queue/');
  expect(queue.branch_protection_injection_mode).toBe('none');
  expect(queue.queue_conditions).toEqual(['base=main', ...required[repo].map(name => `check-success=${name}`)]);
  expect(queue.merge_conditions).toEqual(draft[repo].map(name => `check-success=${name}`));
  // Different CI phases force drafts, even though allow_inplace_checks is now computed.
  expect(queue.merge_conditions).not.toEqual(queue.queue_conditions);
  expect(config).not.toHaveProperty('pull_request_rules');
  expect(config).not.toHaveProperty('merge_protections_settings');
  expect(config.commands_restrictions).toEqual({
    queue: { conditions: ['sender=JamesMillerBlog'] },
    dequeue: { conditions: ['sender=JamesMillerBlog'] },
  });
  expect(read(join(dir, '.mergify.yml'))).not.toMatch(/\b(update_method|update_bot_account|merge_bot_account|allow_inplace_checks|speculative_checks)\s*:/);
  expect(read(join(dir, '.sdlc/protected-paths')).split(/\r?\n/)).toContain('.mergify.yml');
  const docs = read(join(dir, 'docs/merge-queue.md'));
  for (const phrase of ['head-unchanged', 'throwaway PR', '@mergify queue', 'head SHA before and after',
    'rule-suite pass', 'merged by mergify app', 'no bypass', 'sdlc / gate', 'sdlc / grant-valid',
    'branch_protection_injection_mode', 'Mergify Configuration Check NOT PROVEN']) {
    expect(docs).toContain(phrase);
  }
}

describe.each(['agent-tools', 'blog'])('merge queue admin bundle: %s', repo => {
  it('validates the desired landed policy offline', () => assertPolicy(join(fixtures, repo, 'after'), repo));
  it('applies to a frozen copy of main and produces exactly the landed fixtures', () => {
    const temp = mkdtempSync(join(tmpdir(), 'merge-queue-test-'));
    try {
      mkdirSync(join(temp, '.sdlc'), { recursive: true });
      const before = read(join(fixtures, repo, 'before/.sdlc/protected-paths'));
      writeFileSync(join(temp, '.sdlc/protected-paths'), before);
      execFileSync('git', ['apply', '--check', join(bundle, `${repo}.merge-queue.patch`)], { cwd: temp });
      execFileSync('git', ['apply', join(bundle, `${repo}.merge-queue.patch`)], { cwd: temp });
      for (const file of files) expect(read(join(temp, file))).toBe(read(join(fixtures, repo, 'after', file)));
      expect(read(join(temp, '.sdlc/protected-paths'))).toBe(`${before.trimEnd()}\n.mergify.yml\n`);
      assertPolicy(temp, repo);
    } finally { rmSync(temp, { recursive: true, force: true }); }
  });
});

it('documents admin-only apply order and same-push landed tests', () => {
  const text = read(join(bundle, 'README.md'));
  for (const phrase of ['agent-tools then blog', 'same push', 'SDLC_ASSERT_LANDED_MERGE_QUEUE', 'SDLC_BLOG_ROOT']) expect(text).toContain(phrase);
});
it('asserts live agent-tools state when landed (or explicitly requested)', () => {
  if (existsSync(join(root, '.mergify.yml')) || process.env.SDLC_ASSERT_LANDED_MERGE_QUEUE === '1') assertPolicy(root, 'agent-tools');
});
it('asserts live blog state when its checkout is supplied', () => {
  if (process.env.SDLC_BLOG_ROOT) assertPolicy(resolve(process.env.SDLC_BLOG_ROOT), 'blog');
});
