#!/usr/bin/env python3
"""Contained publish helper for JamesMillerBlog/blog (JAM-437).

Creates a fresh per-workspace attested container bound strictly to the target repo,
provisions /run/sdlc/{token,attest.key,attest.pub,attest.cert,proof-context.json},
runs the blog check suite, signs proofs with `sdlc proof run`, opens/updates the PR
with `sdlc pr open --proof`, and always tears down the ephemeral container on exit.
"""

import argparse
import hashlib
import io
import json
import os
import re
import signal
import subprocess
import sys
import tarfile
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_WORKSPACE_HELPER = str(REPO_ROOT / 'bin' / 'sdlc-workspace-container.mjs')
DEFAULT_IMAGE = os.environ.get('SDLC_RECIPE_IMAGE', 'ghcr.io/jamesmillerblog/sdlc-recipe:latest')
DEFAULT_REPO = 'JamesMillerBlog/blog'
TOKEN_RE = re.compile(r'\b(?:ghs_|github_pat_|gho_|ghu_)[A-Za-z0-9_]+')


def redact(text: str) -> str:
    return TOKEN_RE.sub('[REDACTED]', text or '')


def run_cmd(argv, *, input_bytes=None, check=True, cwd=None):
    proc = subprocess.run(
        argv,
        input=input_bytes,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        cwd=cwd,
    )
    if check and proc.returncode != 0:
        stderr = redact(proc.stderr.decode('utf-8', errors='replace').strip())
        raise RuntimeError(f"command failed ({proc.returncode}): {' '.join(argv)}\n{stderr}")
    return proc


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open('rb') as f:
        for chunk in iter(lambda: f.read(65536), b''):
            h.update(chunk)
    return h.hexdigest()


def parse_contract_json(contract_path: Path) -> dict:
    text = contract_path.read_text(encoding='utf-8')
    matches = re.findall(r'```json\s*(\{[\s\S]*?\})\s*```', text)
    if not matches:
        raise ValueError(f'no JSON contract block found in {contract_path}')
    for block in reversed(matches):
        try:
            data = json.loads(block)
        except json.JSONDecodeError:
            continue
        if isinstance(data, dict) and 'requirements' in data:
            return data
    raise ValueError(f'no valid proof contract JSON with requirements in {contract_path}')


def collect_worktree_changes(worktree: Path):
    status = run_cmd(
        ['git', '-C', str(worktree), 'status', '--porcelain', '-z', '--untracked-files=all']
    ).stdout.decode('utf-8', errors='replace')
    changed = []
    deleted = []
    parts = status.split('\0')
    i = 0
    while i < len(parts):
        entry = parts[i]
        i += 1
        if not entry:
            continue
        code = entry[:2]
        rel = entry[3:]
        if 'R' in code or 'C' in code:
            if i < len(parts):
                old_rel = parts[i]
                i += 1
                if 'R' in code:
                    deleted.append(old_rel)
        if 'D' in code and code.strip() == 'D':
            deleted.append(rel)
        else:
            changed.append(rel)
    return changed, deleted


def build_tar_bytes(worktree: Path, rel_paths: list[str]) -> bytes:
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode='w') as tf:
        for rel in rel_paths:
            full = worktree / rel
            if full.is_symlink():
                raise ValueError(f'refusing symlink in worktree transfer (not a regular file): {rel}')
            if not full.is_file():
                raise ValueError(f'refusing non-regular file in worktree transfer: {rel}')
            tf.add(str(full), arcname=rel, recursive=False)
    return buf.getvalue()


def verify_container_repo_binding(cid: str, repo: str) -> None:
    proc = run_cmd(
        ['docker', 'exec', '--user', 'agent', cid, 'cat', '/run/sdlc/attest.cert'],
        check=False,
    )
    if proc.returncode != 0:
        raise RuntimeError(
            f'container {cid[:12]} has no readable /run/sdlc/attest.cert; use a fresh per-workspace container'
        )
    try:
        cert = json.loads(proc.stdout.decode('utf-8'))
    except json.JSONDecodeError as exc:
        raise RuntimeError(f'container {cid[:12]} has invalid attestation cert JSON') from exc
    if cert.get('repo') != repo or cert.get('cid') != cid:
        raise RuntimeError(
            f"container repo binding mismatch: expected {repo} for {cid[:12]}, "
            f"found {cert.get('repo')}; refusing shared container reuse"
        )


def create_workspace_container(workspace_helper: str, repo: str, ticket: str, base: str, image: str) -> dict:
    proc = run_cmd(
        [
            'node',
            workspace_helper,
            'create',
            '--repo',
            repo,
            '--ticket',
            ticket,
            '--base',
            base,
            '--image',
            image,
        ]
    )
    return json.loads(proc.stdout.decode('utf-8'))


def teardown_workspace_container(workspace_helper: str, cid: str) -> None:
    if not cid:
        return
    run_cmd(['node', workspace_helper, 'teardown', '--id', cid], check=False)


def build_driver_js(payload: dict) -> str:
    payload_json = json.dumps(payload)
    return f"""
const fs = require('fs');
const path = require('path');
const {{ spawnSync }} = require('child_process');

const cfg = {payload_json};

function run(cmd, args, opts = {{}}) {{
  const res = spawnSync(cmd, args, {{
    cwd: opts.cwd,
    env: opts.env || process.env,
    input: opts.input,
    encoding: 'utf8',
    stdio: opts.stdio || 'pipe',
  }});
  if (res.status !== 0 && opts.check !== false) {{
    throw new Error(`command failed (${{res.status}}): ${{cmd}} ${{args.join(' ')}}\\n${{res.stderr || ''}}`);
  }}
  return res;
}}

function hasEnrolmentMarker(repoDir) {{
  return (
    fs.existsSync(path.join(repoDir, '.sdlc.json')) ||
    fs.existsSync(path.join(repoDir, 'rules', 'contract-grants.json'))
  );
}}

function resolveSdlc(repoDir) {{
  const candidates = ['/usr/local/bin/sdlc', '/opt/sdlc/bin/sdlc', path.join(repoDir, 'bin', 'sdlc')];
  for (const c of candidates) {{
    if (fs.existsSync(c)) return c;
  }}
  const which = run('sh', ['-c', 'command -v sdlc'], {{ check: false }});
  if (which.status === 0 && which.stdout.trim()) return which.stdout.trim();
  throw new Error('sdlc CLI not found inside container');
}}

function collectProofFiles(dir) {{
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, {{ withFileTypes: true }})) {{
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectProofFiles(full));
    else if (entry.isFile() && entry.name.endsWith('.json')) out.push(full);
  }}
  return out.sort();
}}

function main() {{
  const token = fs.readFileSync('/run/sdlc/token', 'utf8').trim();
  if (!token) throw new Error('empty token in /run/sdlc/token');

  const askpass = '/tmp/.sdlc-git-askpass';
  fs.writeFileSync(
    askpass,
    '#!/bin/sh\\ncase "$1" in *Username*) echo x-access-token ;; *Password*) cat /run/sdlc/token ;; esac\\n',
    {{ mode: 0o700 }},
  );

  const gitEnv = {{
    ...process.env,
    GIT_ASKPASS: askpass,
    GIT_TERMINAL_PROMPT: '0',
    GITHUB_TOKEN: token,
  }};

  const repoDir = '/tmp/work-repo';
  fs.rmSync(repoDir, {{ recursive: true, force: true }});
  run('git', ['clone', `https://github.com/${{cfg.repo}}.git`, repoDir], {{ env: gitEnv }});
  run('git', ['checkout', cfg.base], {{ cwd: repoDir, env: gitEnv }});
  run('git', ['checkout', '-B', cfg.branch], {{ cwd: repoDir, env: gitEnv }});

  run('tar', ['-xf', '/tmp/changes.tar', '-C', repoDir]);
  for (const rel of cfg.deleted) {{
    fs.rmSync(path.join(repoDir, rel), {{ force: true }});
  }}

  run('git', ['config', 'user.name', 'agent-sdlc-tools[bot]'], {{ cwd: repoDir }});
  run('git', ['config', 'user.email', 'agent-sdlc-tools[bot]@users.noreply.github.com'], {{ cwd: repoDir }});
  run('git', ['add', '-A'], {{ cwd: repoDir }});
  run('git', ['commit', '-m', cfg.prText.title], {{ cwd: repoDir }});

  if (cfg.mode === 'enrolled') {{
    if (!hasEnrolmentMarker(repoDir)) {{
      throw new Error('target repository is missing enrollment marker (.sdlc.json or rules/contract-grants.json)');
    }}
    const sdlc = resolveSdlc(repoDir);

    run('pnpm', ['install', '--frozen-lockfile'], {{ cwd: repoDir }});
    for (const script of ['format:check', 'lint', 'typecheck', 'test:coverage', 'build']) {{
      run('pnpm', ['run', script], {{ cwd: repoDir }});
    }}

    const proofRoot = '/tmp/sdlc-proofs';
    fs.rmSync(proofRoot, {{ recursive: true, force: true }});
    fs.mkdirSync(proofRoot, {{ recursive: true }});

    const reqIds = [];
    for (const req of cfg.contract.requirements) {{
      reqIds.push(req.id);
      const reqDir = path.join(proofRoot, req.id);
      fs.mkdirSync(reqDir, {{ recursive: true }});
      const proofArgs = [
        'proof', 'run',
        '--req', req.id,
        '--claim', req.claim,
        '--evidence', `automated check for ${{req.id}}`,
        '--why', `verifies contract requirement ${{req.id}}`,
        '--not-covered', 'none',
        '--source', `contract:${{cfg.ticket}}`,
        '--out', path.join(reqDir, `${{req.id}}.json`),
        '--',
        ...req.check,
      ];
      run(sdlc, proofArgs, {{ cwd: repoDir, env: gitEnv }});
    }}

    const proofFiles = collectProofFiles(proofRoot);
    const prArgs = [
      'pr', 'open',
      '--ticket', cfg.ticket,
      '--reqs', reqIds.join(','),
      '--title', cfg.prText.title,
      '--summary', cfg.prText.summary || cfg.prText.title,
      '--verification', cfg.prText.verification || 'Signed proofs attached.',
      '--risks', cfg.prText.risks || 'None identified.',
    ];
    if (cfg.prText.lease) {{
      prArgs.push('--lease', cfg.prText.lease);
    }}
    for (const pf of proofFiles) {{
      prArgs.push('--proof', pf);
    }}
    if (!cfg.dry) {{
      run(sdlc, prArgs, {{ cwd: repoDir, env: gitEnv }});
    }}
  }} else if (cfg.mode === 'direct') {{
    if (!cfg.dry) {{
      run('git', ['push', 'origin', `HEAD:refs/heads/${{cfg.branch}}`], {{ cwd: repoDir, env: gitEnv }});
    }}
  }}
}}

main();
"""


def main() -> int:
    parser = argparse.ArgumentParser(
        description='Contained publish script for JamesMillerBlog/blog with per-workspace attested containers.'
    )
    parser.add_argument('ticket', help='Linear ticket ID (e.g. JAM-244)')
    parser.add_argument('slug', help='Branch slug')
    parser.add_argument('worktree', help='Path to uncommitted Mac worktree')
    parser.add_argument('contract', help='Path to contract markdown file')
    parser.add_argument('planner_test', help='Relative path to planner test')
    parser.add_argument('planner_test_sha256', help='Expected SHA-256 of planner test')
    parser.add_argument('pr_text', help='Path to PR text JSON file')
    parser.add_argument('--repo', default=DEFAULT_REPO, help='Target GitHub repo (owner/name)')
    parser.add_argument('--container', default=None, help='Existing container ID (must match repo cert)')
    parser.add_argument('--image', default=DEFAULT_IMAGE, help='Pinned recipe image reference')
    parser.add_argument('--workspace-helper', default=DEFAULT_WORKSPACE_HELPER, help='Path to sdlc-workspace-container.mjs')
    parser.add_argument('--mode', choices=['enrolled', 'direct'], default='enrolled', help='Publish mode (default: enrolled)')
    parser.add_argument('--allow-direct', action='store_true', help='Explicit opt-in required for --mode direct')
    parser.add_argument('--base', default=None, help='Base commit SHA (40 hex chars; defaults to worktree HEAD)')
    parser.add_argument('--dry', action='store_true', help='Dry run (still provisions and tears down ephemeral container)')
    args = parser.parse_args()

    if args.mode == 'direct' and not args.allow_direct:
        sys.stderr.write('error: --mode direct requires explicit --allow-direct opt-in\n')
        return 1

    worktree = Path(args.worktree).resolve()
    contract_path = Path(args.contract).resolve()
    pr_text_path = Path(args.pr_text).resolve()

    actual_sha = sha256_file(worktree / args.planner_test)
    if actual_sha != args.planner_test_sha256:
        sys.stderr.write(
            f'error: planner test SHA-256 mismatch for {args.planner_test}: '
            f'expected {args.planner_test_sha256}, got {actual_sha}\n'
        )
        return 1

    base = args.base or run_cmd(['git', '-C', str(worktree), 'rev-parse', 'HEAD']).stdout.decode('utf-8').strip()
    contract = parse_contract_json(contract_path)
    pr_text = json.loads(pr_text_path.read_text(encoding='utf-8'))
    changed, deleted = collect_worktree_changes(worktree)
    tar_bytes = build_tar_bytes(worktree, changed)

    created_cid = None
    active_cid = args.container

    def handle_signal(signum, _frame):
        if created_cid:
            teardown_workspace_container(args.workspace_helper, created_cid)
        sys.exit(128 + signum)

    signal.signal(signal.SIGINT, handle_signal)
    signal.signal(signal.SIGTERM, handle_signal)

    try:
        if active_cid:
            if args.mode == 'enrolled':
                verify_container_repo_binding(active_cid, args.repo)
        else:
            created = create_workspace_container(
                args.workspace_helper, args.repo, args.ticket, base, args.image
            )
            created_cid = created['id']
            active_cid = created_cid

        run_cmd(
            ['docker', 'exec', '-i', '--user', 'agent', active_cid, 'sh', '-c', 'cat > /tmp/changes.tar'],
            input_bytes=tar_bytes,
        )

        driver_js = build_driver_js(
            {
                'repo': args.repo,
                'ticket': args.ticket,
                'base': base,
                'branch': f'sdlc/{args.ticket}/{args.slug}',
                'mode': args.mode,
                'dry': args.dry,
                'deleted': deleted,
                'contract': contract,
                'prText': pr_text,
            }
        )
        run_cmd(
            ['docker', 'exec', '-i', '--user', 'agent', active_cid, 'node', '-'],
            input_bytes=driver_js.encode('utf-8'),
        )
        return 0
    finally:
        if created_cid:
            teardown_workspace_container(args.workspace_helper, created_cid)


if __name__ == '__main__':
    raise SystemExit(main())
