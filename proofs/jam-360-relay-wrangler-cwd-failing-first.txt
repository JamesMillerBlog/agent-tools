
 RUN  v3.2.7 <REPO>

 ❯ test/relay-wrangler-cwd.test.js (7 tests | 3 failed | 2 skipped) 65ms
   ✓ relay/wrangler.toml [build] cwd fix (JAM-360) > strict parser rejects missing [build], missing cwd, and detects out-of-repo escape 1ms
   ✓ relay/wrangler.toml [build] cwd fix (JAM-360) > deploy-private.mjs spawns wrangler with cwd = repo root 0ms
   × relay/wrangler.toml [build] cwd fix (JAM-360) > patches/relay-wrangler-cwd bundle contains patch and README with apply order and rollback 5ms
     → missing relay-wrangler-cwd.patch: expected false to be true // Object.is equality
   × relay/wrangler.toml [build] cwd fix (JAM-360) > patched relay/wrangler.toml resolves [build] script inside the repo to an existing file 38ms
     → git apply --check failed: error: can't open patch '<REPO>/patches/relay-wrangler-cwd/relay-wrangler-cwd.patch': No such file or directory

   × relay/wrangler.toml [build] cwd fix (JAM-360) > patch applies cleanly on unpatched main via git apply --check 19ms
     → error: can't open patch '<REPO>/patches/relay-wrangler-cwd/relay-wrangler-cwd.patch': No such file or directory
: expected 128 to be +0 // Object.is equality
   ↓ relay/wrangler.toml [build] cwd fix (JAM-360) > patch reverses cleanly once landed via git apply --reverse --check
   ↓ relay/wrangler.toml [build] cwd fix (JAM-360) > live relay/wrangler.toml [build] script resolves inside the repo

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 3 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  test/relay-wrangler-cwd.test.js > relay/wrangler.toml [build] cwd fix (JAM-360) > patches/relay-wrangler-cwd bundle contains patch and README with apply order and rollback
AssertionError: missing relay-wrangler-cwd.patch: expected false to be true // Object.is equality

- Expected
+ Received

- true
+ false

 ❯ test/relay-wrangler-cwd.test.js:120:72
    118| 
    119|   it('patches/relay-wrangler-cwd bundle contains patch and README with…
    120|     expect(existsSync(PATCH_PATH), 'missing relay-wrangler-cwd.patch')…
       |                                                                        ^
    121|     expect(existsSync(README_PATH), 'missing README.md').toBe(true);
    122|     const readme = readFileSync(README_PATH, 'utf8');

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/3]⎯

 FAIL  test/relay-wrangler-cwd.test.js > relay/wrangler.toml [build] cwd fix (JAM-360) > patched relay/wrangler.toml resolves [build] script inside the repo to an existing file
Error: git apply --check failed: error: can't open patch '<REPO>/patches/relay-wrangler-cwd/relay-wrangler-cwd.patch': No such file or directory

 ❯ applyPatchToTempCopy test/relay-wrangler-cwd.test.js:88:35
     86|     if (init.status !== 0) throw new Error(`git init failed: ${init.st…
     87|     const check = spawnSync('git', ['apply', '--check', patchPath], { …
     88|     if (check.status !== 0) throw new Error(`git apply --check failed:…
       |                                   ^
     89|     const apply = spawnSync('git', ['apply', patchPath], { cwd: tmp, e…
     90|     if (apply.status !== 0) throw new Error(`git apply failed: ${apply…
 ❯ test/relay-wrangler-cwd.test.js:135:54

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/3]⎯

 FAIL  test/relay-wrangler-cwd.test.js > relay/wrangler.toml [build] cwd fix (JAM-360) > patch applies cleanly on unpatched main via git apply --check
AssertionError: error: can't open patch '<REPO>/patches/relay-wrangler-cwd/relay-wrangler-cwd.patch': No such file or directory
: expected 128 to be +0 // Object.is equality

- Expected
+ Received

- 0
+ 128

 ❯ test/relay-wrangler-cwd.test.js:146:36
    144|   it.skipIf(isAlreadyLanded)('patch applies cleanly on unpatched main …
    145|     const res = spawnSync('git', ['apply', '--check', PATCH_PATH], { c…
    146|     expect(res.status, res.stderr).toBe(0);
       |                                    ^
    147|   });
    148| 

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[3/3]⎯


 Test Files  1 failed (1)
      Tests  3 failed | 2 passed | 2 skipped (7)
   Start at  10:10:51
   Duration  239ms (transform 25ms, setup 0ms, collect 17ms, tests 65ms, environment 0ms, prepare 44ms)
EXIT_CODE=1
