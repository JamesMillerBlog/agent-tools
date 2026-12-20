import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

// bin/grant-valid.mjs is layered by admin-landed patches: cp2b, s3, then s3d (hidden grant lines) and
// mergefix (completed-only check runs). Earlier-layer suites test the earlier shape, so when the later
// patches have landed they are reversed on the scratch copy first (newest first). No-op before landing.
export function unlayerLater(dir, repoDir, which = 'agent-tools') {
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
