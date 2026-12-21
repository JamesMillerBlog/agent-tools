# Blog workflow-test audit — JAM-358

Audited a fresh public clone of `JamesMillerBlog/blog`, branch `main`, commit `f717ea86d47a507d3f9a7632acfc0934d774d2c4` (2026-12-21). Clone used `GIT_TERMINAL_PROMPT=0 git -c credential.helper= clone --depth 1 --branch main`; no credential helper, keys, tokens or GitHub writes. Clone exit: **0**.

## Complete candidate list

Recursively inspected all **65** tracked `*.test.{mjs,js,ts,tsx}` / `*.spec.{js,ts,tsx}` files, including `scripts/release`, infrastructure, web unit tests and Playwright tests. Searched file content for `.github/workflows`, `grant-valid`, `sdlc.yml`, and git apply/revert invocations. Exactly one test file references workflow text:

| File | Existing assertions | Risk / action included in blog.patch |
| --- | --- | --- |
| `scripts/release/sdlc-workflow.test.mjs` | Seven tests: queue-bypass existence, if clauses, conditional check name, permissions/timeout, real gate's negated clauses, gate/release/queue complements, exact gate pin and release job preservation. | Original seven assertions continue to pass because existing gate/bypass definitions are unchanged. Extend this **same file** in the blog patch with actual landed-state native-name/pin/no-checkout checks, explicit opened/synchronize/reopened types, trusted comment-expression filter, success never rerun for any trigger, failure/cancelled retries, and comment scope limited to one PR. |

A broader sweep for any `workflows`, `apply`, `reverse`, `revert`, `child_process`, `execFile`, or `spawnSync` tokens also surfaced `web/src/components/mdx/split-media.test.tsx`; inspected in full, its `reverse` references are only a React layout prop/CSS class, not git or workflow behavior.

**Zero test files apply or reverse any patch.** The other 64 test files contain no workflow-text or git-apply/revert references and need no change for this landing. No release workflow test was deferred to a later push. Blog patch includes the workflow test update atomically with both workflow changes, satisfying: patches that land must update or remove tests that git-apply them. New assertions read actual landed workflows; no test git-applies this new patch.

## Reproduce audit

```sh
# Clone already pinned to the SHA above; file-name matching includes cjs/mjs variants.
python3 - <<'PY'
from pathlib import Path
import re
root = Path('/path/to/blog')
files = [p for p in root.rglob('*') if p.is_file() and '.git' not in p.parts
         and re.search(r'\.(test|spec)\.[cm]?[jt]sx?$', p.name)]
print('test_files=', len(files))
for path in files:
    if re.search(r'\.github/workflows|git.{0,30}(apply|revert)|grant-valid|sdlc\.yml', path.read_text()):
        print(path.relative_to(root))
PY
node --test scripts/release/*.test.mjs
```

Audit command exit **0**; output: `test_files=65`, only `scripts/release/sdlc-workflow.test.mjs`. Original main test command before applying changes exited **0**, seven tests passed. Scratch landing in this actual main clone: `git apply --check` exit **0**; `git apply` exit **0**; `node --test scripts/release/*.test.mjs` exit **0**, **17 passed** (all seven original plus ten new checks); `actionlint .github/workflows/sdlc.yml .github/workflows/grant-valid.yml` exit **0** with default shellcheck integration. Full command context is recorded in `/tmp/proof-gv.md`; original baseline pass is not substituted for landed-state proof. Re-audit if blog main changes after this pinned snapshot.
