
 RUN  v3.2.7 <repo>

 ❯ test/keith-claude-agent.test.js (68 tests | 13 failed) 41ms
   ✓ JAM-349 setup-token design: /run/sdlc/claude/oauth-token + wrapper child-only env > plan describes setup-token wrapper at /opt/keith-tools/bin/claude and tmpfs CLAUDE_CONFIG_DIR 2ms
   ✓ JAM-349 setup-token design: /run/sdlc/claude/oauth-token + wrapper child-only env > injectClaudeCredential writes setup-token to /run/sdlc/claude/oauth-token (0400, uid 1001, tmpfs dir 0700) 1ms
   ✓ JAM-349 setup-token design: /run/sdlc/claude/oauth-token + wrapper child-only env > injectClaudeCredential rejects old OAuth JSON blob starting with '{' 1ms
   ✓ JAM-349 setup-token design: /run/sdlc/claude/oauth-token + wrapper child-only env > wrapper sets CLAUDE_CODE_OAUTH_TOKEN ONLY for its exec'd child and disables updates/telemetry (no apiKeyHelper) 1ms
   ✓ JAM-349 setup-token design: /run/sdlc/claude/oauth-token + wrapper child-only env > probe accepts valid /run/sdlc/claude tmpfs dir with 0400 oauth-token 1ms
   × JAM-349 setup-token design: /run/sdlc/claude/oauth-token + wrapper child-only env > probe accepts signed-out /run/sdlc/claude with only Orca runtime files and reports claudeCredential absent 7ms
     → expected 1 to be +0 // Object.is equality
   × JAM-349 setup-token design: /run/sdlc/claude/oauth-token + wrapper child-only env > probe accepts /run/sdlc/claude with Orca files, oauth-token, CLI files, and allowlisted 0700 subdirs 1ms
     → expected 1 to be +0 // Object.is equality
   ✓ JAM-349 setup-token design: /run/sdlc/claude/oauth-token + wrapper child-only env > probe accepts empty signed-out /run/sdlc/claude dir and reports claudeCredential absent 0ms
   ✓ JAM-349 setup-token design: /run/sdlc/claude/oauth-token + wrapper child-only env > probe still rejects CLAUDE_CODE_OAUTH_TOKEN in non-claude process env 0ms
   ✓ JAM-349 setup-token design: /run/sdlc/claude/oauth-token + wrapper child-only env > probe rejects /run/sdlc/claude when missing metadata without leaking entry names 0ms
   ✓ JAM-349 setup-token design: /run/sdlc/claude/oauth-token + wrapper child-only env > probe rejects /run/sdlc/claude when not on tmpfs without leaking entry names 0ms
   ✓ JAM-349 setup-token design: /run/sdlc/claude/oauth-token + wrapper child-only env > probe rejects /run/sdlc/claude when mode 0755 without leaking entry names 0ms
   ✓ JAM-349 setup-token design: /run/sdlc/claude/oauth-token + wrapper child-only env > probe rejects /run/sdlc/claude when wrong uid without leaking entry names 0ms
   ✓ JAM-349 setup-token design: /run/sdlc/claude/oauth-token + wrapper child-only env > probe rejects /run/sdlc/claude when symlink dir without leaking entry names 0ms
   ✓ JAM-349 setup-token design: /run/sdlc/claude/oauth-token + wrapper child-only env > probe rejects /run/sdlc/claude when oauth-token mode 0600 without leaking entry names 0ms
   ✓ JAM-349 setup-token design: /run/sdlc/claude/oauth-token + wrapper child-only env > probe rejects /run/sdlc/claude when oauth-token symlink without leaking entry names 0ms
   × JAM-349 setup-token design: /run/sdlc/claude/oauth-token + wrapper child-only env > probe rejects /run/sdlc/claude when oauth-token oversized (>1 MiB) without leaking entry names 3ms
     → expected { exitCode: +0, …(4) } to match object { exitCode: 1, …(1) }
(17 matching properties omitted from actual)
   ✓ JAM-349 setup-token design: /run/sdlc/claude/oauth-token + wrapper child-only env > probe rejects /run/sdlc/claude when oauth-token is directory without leaking entry names 0ms
   × JAM-349 setup-token design: /run/sdlc/claude/oauth-token + wrapper child-only env > probe rejects /run/sdlc/claude when settings.json mode 0644 without leaking entry names 1ms
     → expected { exitCode: +0, …(4) } to match object { exitCode: 1, …(1) }
(17 matching properties omitted from actual)
   × JAM-349 setup-token design: /run/sdlc/claude/oauth-token + wrapper child-only env > probe rejects /run/sdlc/claude when settings.json executable bit (0700) without leaking entry names 1ms
     → expected { exitCode: +0, …(4) } to match object { exitCode: 1, …(1) }
(17 matching properties omitted from actual)
   × JAM-349 setup-token design: /run/sdlc/claude/oauth-token + wrapper child-only env > probe rejects /run/sdlc/claude when settings.json mode 0400 (non-token file must be 0600) without leaking entry names 0ms
     → expected { exitCode: +0, …(4) } to match object { exitCode: 1, …(1) }
(17 matching properties omitted from actual)
   ✓ JAM-349 setup-token design: /run/sdlc/claude/oauth-token + wrapper child-only env > probe rejects /run/sdlc/claude when settings.json wrong uid without leaking entry names 0ms
   ✓ JAM-349 setup-token design: /run/sdlc/claude/oauth-token + wrapper child-only env > probe rejects /run/sdlc/claude when settings.json symlink without leaking entry names 0ms
   × JAM-349 setup-token design: /run/sdlc/claude/oauth-token + wrapper child-only env > probe rejects /run/sdlc/claude when settings.json oversized (>1 MiB) without leaking entry names 0ms
     → expected { exitCode: +0, …(4) } to match object { exitCode: 1, …(1) }
(17 matching properties omitted from actual)
   × JAM-349 setup-token design: /run/sdlc/claude/oauth-token + wrapper child-only env > probe rejects /run/sdlc/claude when settings.json missing size metadata without leaking entry names 0ms
     → expected { exitCode: +0, …(4) } to match object { exitCode: 1, …(1) }
(17 matching properties omitted from actual)
   × JAM-349 setup-token design: /run/sdlc/claude/oauth-token + wrapper child-only env > probe rejects /run/sdlc/claude when settings.json is directory without leaking entry names 1ms
     → expected { exitCode: +0, …(4) } to match object { exitCode: 1, …(1) }
(17 matching properties omitted from actual)
   ✓ JAM-349 setup-token design: /run/sdlc/claude/oauth-token + wrapper child-only env > probe rejects /run/sdlc/claude when keybindings.json executable bit (0700) without leaking entry names 0ms
   ✓ JAM-349 setup-token design: /run/sdlc/claude/oauth-token + wrapper child-only env > probe rejects /run/sdlc/claude when orca-agent-view.json oversized (>1 MiB) without leaking entry names 0ms
   × JAM-349 setup-token design: /run/sdlc/claude/oauth-token + wrapper child-only env > probe rejects /run/sdlc/claude when projects as regular file instead of directory without leaking entry names 0ms
     → expected { exitCode: +0, …(4) } to match object { exitCode: 1, …(1) }
(17 matching properties omitted from actual)
   × JAM-349 setup-token design: /run/sdlc/claude/oauth-token + wrapper child-only env > probe rejects /run/sdlc/claude when projects dir mode 0755 without leaking entry names 0ms
     → expected { exitCode: +0, …(4) } to match object { exitCode: 1, …(1) }
(17 matching properties omitted from actual)
   ✓ JAM-349 setup-token design: /run/sdlc/claude/oauth-token + wrapper child-only env > probe rejects /run/sdlc/claude when projects dir wrong uid without leaking entry names 0ms
   ✓ JAM-349 setup-token design: /run/sdlc/claude/oauth-token + wrapper child-only env > probe rejects /run/sdlc/claude when symlinked session dir without leaking entry names 0ms
   ✓ JAM-349 setup-token design: /run/sdlc/claude/oauth-token + wrapper child-only env > probe rejects /run/sdlc/claude when unknown subdirectory without leaking entry names 0ms
   ✓ JAM-349 setup-token design: /run/sdlc/claude/oauth-token + wrapper child-only env > probe rejects /run/sdlc/claude when old .credentials.json present without leaking entry names 0ms
   ✓ JAM-349 setup-token design: /run/sdlc/claude/oauth-token + wrapper child-only env > probe rejects /run/sdlc/claude when pem file present without leaking entry names 0ms
   ✓ JAM-349 setup-token design: /run/sdlc/claude/oauth-token + wrapper child-only env > probe rejects /run/sdlc/claude when non-keybindings key file present without leaking entry names 0ms
   ✓ JAM-349 setup-token design: /run/sdlc/claude/oauth-token + wrapper child-only env > probe rejects /run/sdlc/claude when sk-ant named file present without leaking entry names 0ms
   ✓ JAM-349 setup-token design: /run/sdlc/claude/oauth-token + wrapper child-only env > probe rejects /run/sdlc/claude when oauth named file other than oauth-token present without leaking entry names 0ms
   ✓ JAM-349 setup-token design: /run/sdlc/claude/oauth-token + wrapper child-only env > probe rejects /run/sdlc/claude when unexpected file in claude dir without leaking entry names 0ms
   × JAM-349 setup-token design: /run/sdlc/claude/oauth-token + wrapper child-only env > probe rejects /run/sdlc/claude when duplicate entry name without leaking entry names 0ms
     → expected { exitCode: +0, …(4) } to match object { exitCode: 1, …(1) }
(17 matching properties omitted from actual)
   ✓ JAM-349 MUST 1 & 2: host cache hardening, download cap, streaming hash, atomic in-container verify > pins linux-arm64 and linux-x64 with valid SHA-256 checksums 0ms
   ✓ JAM-349 MUST 1 & 2: host cache hardening, download cap, streaming hash, atomic in-container verify > buildDownloadArgs enforces --max-filesize and TLS without redirects 0ms
   ✓ JAM-349 MUST 1 & 2: host cache hardening, download cap, streaming hash, atomic in-container verify > creates cache dir 0700 and stores cached binary 0600 (not executable on Mac) 6ms
   ✓ JAM-349 MUST 1 & 2: host cache hardening, download cap, streaming hash, atomic in-container verify > reuses checksum-matching cached binary without downloading 2ms
   ✓ JAM-349 MUST 1 & 2: host cache hardening, download cap, streaming hash, atomic in-container verify > fails closed on SHA-256 mismatch and leaves no file in cache 2ms
   ✓ JAM-349 MUST 1 & 2: host cache hardening, download cap, streaming hash, atomic in-container verify > installKeithClaude stages, verifies sha256sum in-container, chowns flag root:root, and moves atomically (MUST 1, NICE 1) 1ms
   ✓ JAM-349 MUST 1 & 2: host cache hardening, download cap, streaming hash, atomic in-container verify > installKeithClaude skips ~350 MB copy when container already matches pinned version and sha256 (NICE 1) 0ms
   ✓ JAM-349 MUST 1 & 2: host cache hardening, download cap, streaming hash, atomic in-container verify > installKeithClaude refuses sdlc-computer and authtest-computer 0ms
   ✓ JAM-349 MUST 3: probe enforces claudeCli presence, version pin, parent dirs, no symlinks, flag ownership > accepts valid detected read-only claudeCli at pinned version 0ms
   ✓ JAM-349 MUST 3: probe enforces claudeCli presence, version pin, parent dirs, no symlinks, flag ownership > rejects claudeCli when not installed 0ms
   ✓ JAM-349 MUST 3: probe enforces claudeCli presence, version pin, parent dirs, no symlinks, flag ownership > rejects claudeCli when not detected 0ms
   ✓ JAM-349 MUST 3: probe enforces claudeCli presence, version pin, parent dirs, no symlinks, flag ownership > rejects claudeCli when writable by agent 0ms
   ✓ JAM-349 MUST 3: probe enforces claudeCli presence, version pin, parent dirs, no symlinks, flag ownership > rejects claudeCli when owned by agent uid 1001 0ms
   ✓ JAM-349 MUST 3: probe enforces claudeCli presence, version pin, parent dirs, no symlinks, flag ownership > rejects claudeCli when missing from orcad PATH 0ms
   ✓ JAM-349 MUST 3: probe enforces claudeCli presence, version pin, parent dirs, no symlinks, flag ownership > rejects claudeCli when wrong bin path 0ms
   ✓ JAM-349 MUST 3: probe enforces claudeCli presence, version pin, parent dirs, no symlinks, flag ownership > rejects claudeCli when wrong binDir 0ms
   ✓ JAM-349 MUST 3: probe enforces claudeCli presence, version pin, parent dirs, no symlinks, flag ownership > rejects claudeCli when wrong libexecDir 0ms
   ✓ JAM-349 MUST 3: probe enforces claudeCli presence, version pin, parent dirs, no symlinks, flag ownership > rejects claudeCli when wrong binaryPath 0ms
   ✓ JAM-349 MUST 3: probe enforces claudeCli presence, version pin, parent dirs, no symlinks, flag ownership > rejects claudeCli when wrong installDir 0ms
   ✓ JAM-349 MUST 3: probe enforces claudeCli presence, version pin, parent dirs, no symlinks, flag ownership > rejects claudeCli when wrong versionPath 0ms
   ✓ JAM-349 MUST 3: probe enforces claudeCli presence, version pin, parent dirs, no symlinks, flag ownership > rejects claudeCli when wrong flagPath 0ms
   ✓ JAM-349 MUST 3: probe enforces claudeCli presence, version pin, parent dirs, no symlinks, flag ownership > rejects claudeCli when stale version 0ms
   ✓ JAM-349 MUST 3: probe enforces claudeCli presence, version pin, parent dirs, no symlinks, flag ownership > rejects claudeCli when missing version 0ms
   ✓ JAM-349 MUST 4: auto-updater, telemetry, error reporting, CLAUDE_CONFIG_DIR env; orcad never gets token > exports KEITH_ORCAD_ENV without CLAUDE_CODE_OAUTH_TOKEN or ANTHROPIC_API_KEY 0ms
   ✓ JAM-349 MUST 4: auto-updater, telemetry, error reporting, CLAUDE_CONFIG_DIR env; orcad never gets token > computer-supervisor sets PATH, CLAUDE_CONFIG_DIR, telemetry-off env, and strips CLAUDE_CODE_OAUTH_TOKEN from orcad 0ms
   × JAM-349 MUST 4: auto-updater, telemetry, error reporting, CLAUDE_CONFIG_DIR env; orcad never gets token > keith-observe skips CLAUDE_CODE_OAUTH_TOKEN only for /opt/keith-tools/libexec/claude and reads /run/sdlc/claude/oauth-token 2ms
     → expected 'function observeRunSdlcClaude() {\n  …' to contain 'isDirectory: est.isDirectory()'
   ✓ JAM-349 MUST 4: auto-updater, telemetry, error reporting, CLAUDE_CONFIG_DIR env; orcad never gets token > readKeithClaudeStatus surfaces errors instead of silently swallowing them (NICE 4) 0ms
   ✓ JAM-349 MUST 4: auto-updater, telemetry, error reporting, CLAUDE_CONFIG_DIR env; orcad never gets token > egress allowlist remains the exact six approved hosts 0ms

 Test Files  1 failed (1)
      Tests  13 failed | 55 passed (68)
   Start at  09:59:06
   Duration  417ms (transform 96ms, setup 0ms, collect 138ms, tests 41ms, environment 0ms, prepare 79ms)

EXIT_CODE=1
