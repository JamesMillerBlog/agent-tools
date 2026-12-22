#!/usr/bin/env bash
# Deterministic Stage 2 image digest bump for JAM-373.
# Usage: scripts/bump-image-digest.sh <sha256:64-hex-new-digest> [--repo-root <path>]
# Replaces the current image.lock digest in:
#   - image.lock
#   - .github/workflows/gate.yml
#   - .github/workflows/grant-valid.yml
#   - .github/workflows/proof-replay.yml (both SDLC_PROOF_IMAGE lines)
#   - .github/workflows/self-gate.yml (if present and still pinned)
#   - patches/grant-waiting/expected/.github/workflows/grant-valid.yml.txt (if present)
#   - patches/grant-waiting/blog.patch (added '+' image pin line, if present)
# Fails closed if the digest format is invalid, old digest is missing, or any old
# digest remains in active lock/workflow files.
set -euo pipefail

if [ "$#" -lt 1 ] || [ "$#" -gt 3 ]; then
  printf 'usage: %s <sha256:64-hex> [--repo-root <path>]\n' "$0" >&2
  exit 2
fi

NEW_DIGEST="$1"
REPO_ROOT="$(pwd)"
if [ "${2:-}" = "--repo-root" ]; then
  REPO_ROOT="${3:?--repo-root requires a path}"
elif [ -n "${2:-}" ]; then
  printf 'unknown argument: %s\n' "$2" >&2
  exit 2
fi

if ! printf '%s\n' "$NEW_DIGEST" | grep -Eq '^sha256:[a-f0-9]{64}$'; then
  printf 'error: new digest must match ^sha256:[a-f0-9]{64}$ (got: %s)\n' "$NEW_DIGEST" >&2
  exit 2
fi

node --input-type=module - "$REPO_ROOT" "$NEW_DIGEST" <<'JS'
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [, , root, newDigest] = process.argv;
const lockPath = join(root, 'image.lock');
if (!existsSync(lockPath)) {
  console.error(`error: missing ${lockPath}`);
  process.exit(1);
}
const lockText = readFileSync(lockPath, 'utf8');
const match = lockText.match(/^digest:\s*(sha256:[a-f0-9]{64})\s*$/m);
if (!match) {
  console.error('error: could not parse current digest from image.lock');
  process.exit(1);
}
const oldDigest = match[1];
if (oldDigest === newDigest) {
  console.log(`No-op: image.lock already at ${newDigest}`);
  process.exit(0);
}

const activeTargets = [
  'image.lock',
  '.github/workflows/gate.yml',
  '.github/workflows/grant-valid.yml',
  '.github/workflows/proof-replay.yml',
  '.github/workflows/self-gate.yml',
];
const optionalTargets = [
  'patches/grant-waiting/expected/.github/workflows/grant-valid.yml.txt',
];

let totalReplacements = 0;
for (const rel of [...activeTargets, ...optionalTargets]) {
  const full = join(root, rel);
  if (!existsSync(full)) continue;
  const before = readFileSync(full, 'utf8');
  const count = before.split(oldDigest).length - 1;
  if (count === 0) continue;
  const after = before.replaceAll(oldDigest, newDigest);
  writeFileSync(full, after, 'utf8');
  totalReplacements += count;
  console.log(`updated ${rel} (${count} replacement${count === 1 ? '' : 's'})`);
}

// In blog.patch, update ONLY added ('+') image lines (never '-' context/removed lines).
const blogPatch = join(root, 'patches/grant-waiting/blog.patch');
if (existsSync(blogPatch)) {
  const lines = readFileSync(blogPatch, 'utf8').split('\n');
  let blogHits = 0;
  const updated = lines.map(line => {
    if (line.startsWith('+') && !line.startsWith('+++') && line.includes('ghcr.io/jamesmillerblog/agent-tools/sdlc@sha256:')) {
      const next = line.replace(/sha256:[a-f0-9]{64}/g, newDigest);
      if (next !== line) blogHits++;
      return next;
    }
    return line;
  });
  if (blogHits === 0 && readFileSync(blogPatch, 'utf8').includes('ghcr.io/jamesmillerblog/agent-tools/sdlc@sha256:')) {
    console.log('note: patches/grant-waiting/blog.patch keeps its base context digest for git apply; bump blog image digest in blog after applying blog.patch');
  }
  if (blogHits > 0) {
    writeFileSync(blogPatch, updated.join('\n'), 'utf8');
    totalReplacements += blogHits;
    console.log(`updated patches/grant-waiting/blog.patch (${blogHits} added image pin line${blogHits === 1 ? '' : 's'})`);
  }
}

if (totalReplacements === 0) {
  console.error(`error: zero replacements made for ${oldDigest}`);
  process.exit(1);
}

// Verify zero occurrences of oldDigest remain in active lock/workflow targets.
const leftovers = [];
for (const rel of activeTargets) {
  const full = join(root, rel);
  if (!existsSync(full)) continue;
  if (readFileSync(full, 'utf8').includes(oldDigest)) leftovers.push(rel);
}
if (leftovers.length > 0) {
  console.error(`error: old digest ${oldDigest} still present in: ${leftovers.join(', ')}`);
  process.exit(1);
}
console.log(`OK: bumped ${oldDigest} -> ${newDigest} (${totalReplacements} total replacement(s)); 0 leftovers in active targets`);
JS
