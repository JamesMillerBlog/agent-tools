# Proof: historical protected-paths test asserts landed state
Head: 96e9a00c000a3fd4cb19654ec780bff27084205f

Before (main d7181b6): test/ci.test.js admin protected-paths patch test failed because .mergify.yml landed in .sdlc/protected-paths (git apply of the old patch no longer applies forward or in reverse).

Command: npx vitest run test/ci.test.js
exit code: 0
PASS: 75 of 75 tests (expected all pass)

Coverage kept: every line the historical patch adds is still asserted present in the current list, and the list must parse with more than 10 entries.
