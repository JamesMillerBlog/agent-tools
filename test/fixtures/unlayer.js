import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// Normalize only historical scratch fixtures, never the live verifier under test.
export function historicalGrantSource(source) {
  const tightened = "    // A valid grant is one check per head: a second valid comment (different summary) must not add a run.\n    const same = latest && latest.status === 'completed' && latest.conclusion === conclusion && (conclusion === 'success' || latest.output?.summary === summary);\n    if (same) return false;";
  return source.replace(tightened, "    if (latest && latest.status === 'completed' && latest.conclusion === conclusion && latest.output?.summary === summary) return false;");
}

// bin/grant-valid.mjs is layered by admin-landed patches: cp2b, s3, then s3d (hidden grant lines) and
// mergefix (completed-only check runs). Earlier-layer suites test the earlier shape, so when the later
// patches have landed they are reversed on the scratch copy first (newest first). No-op before landing.
export function unlayerLater(dir, repoDir, which = 'agent-tools') {
  // Main tightened success idempotency after mergefix landed. Normalize only the
  // scratch fixture to that historical patch's exact shape before reversing it.
  const file = join(dir, 'bin/grant-valid.mjs');
  writeFileSync(file, historicalGrantSource(readFileSync(file, 'utf8')));
  const names = which === 'blog'
    ? ['patches/mergefix/blog.grant-valid-completed-only.patch', 'patches/s3d/blog.grant-valid-extract.patch']
    : ['patches/mergefix/grant-valid-completed-only.patch', 'patches/s3d/grant-valid-extract.patch'];
  for (const name of names) {
    const patch = join(repoDir, name);
    if (!existsSync(patch)) continue;
    try { execFileSync('git', ['apply', '--check', '--reverse', '--include=bin/*', patch], { cwd: dir, stdio: 'pipe' }); } catch { continue; }
    execFileSync('git', ['apply', '--reverse', '--include=bin/*', patch], { cwd: dir, stdio: 'pipe' });
  }
}
