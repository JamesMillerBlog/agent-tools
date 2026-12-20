// Run a fixed script inside a disposable sdlc recipe container (same pattern as src/commands/push-from-container.js).
// The token is minted by the recipe for ONE repository and stays in the container. Host GitHub credentials are
// never forwarded. Subprocess stderr is dropped: it may contain credentials or private terms.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

export const ROOT = fileURLToPath(new URL('../../', import.meta.url));
export const STAGE_DIR = '/tmp/sdlc-s34';

// run(command, args, {input?}) -> {code, stdout:string}. Unlike publish(), a nonzero exit keeps stdout
// (pr-ready exits 1 with a JSON verdict). Rejects only if the process cannot start.
export function defaultRun(env, cwd = ROOT) {
  return (command, args, { input } = {}) => new Promise((accept, reject) => {
    const child = spawn(command, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
    const chunks = [];
    child.stdout.on('data', c => chunks.push(c));
    child.stderr.resume();
    child.stdin.on('error', () => {});
    const timer = setTimeout(() => child.kill('SIGKILL'), 600_000);
    timer.unref();
    child.on('error', () => { clearTimeout(timer); reject(new Error(`${command} could not start`)); });
    child.on('close', code => { clearTimeout(timer); accept({ code, stdout: Buffer.concat(chunks).toString('utf8'), raw: Buffer.concat(chunks) }); });
    child.stdin.end(input);
  });
}

// Strip every host GitHub credential variable before anything is spawned.
export function cleanEnv(env) {
  const out = { ...env };
  for (const k of ['GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'SDLC_PUBLIC_CLONE', 'SDLC_REPO_REF', 'ORCA_REPO_REF']) delete out[k];
  return out;
}

const must = async (promise, what) => {
  const r = await promise;
  if (r.code !== 0) throw new Error(`${what} failed (exit ${r.code}); subprocess output withheld`);
  return r;
};

// fn receives {inside(argv, input?) -> {code, stdout}, stage(files)} bound to one container for `repo`.
export async function withContainer(repo, fn, { env = process.env, run, root = ROOT } = {}) {
  const e = cleanEnv(env);
  e.SDLC_REPO = repo;
  e.ORCA_VM_INSTANCE_ID = `grant-${process.pid}-${Date.now()}`;
  const runWithEnv = run ?? defaultRun(e, root);
  let attempted = false;
  try {
    attempted = true;
    const created = JSON.parse((await must(runWithEnv(process.execPath, [join(root, 'bin/sdlc'), 'recipe', 'create', 'mac-docker']), 'recipe create')).stdout);
    const id = created.userData?.containerId;
    const project = created.connection?.projectRoot;
    if (!/^[a-f0-9]{64}$/.test(id ?? '') || !/^\/work\/[\w.-]+$/.test(project ?? '')) throw new Error('Invalid recipe result');
    const inside = (argv, input) => runWithEnv('docker', ['exec', ...(input ? ['-i'] : []), '--user', 'agent', '--workdir', project, id, ...argv], { input });
    // Copy fixed repo files into the container over stdin (no bind mounts), relative paths preserved.
    const stage = async files => {
      const tar = await must(runWithEnv('tar', ['-cf', '-', '-C', root, ...files]), 'tar');
      await must(inside(['sh', '-c', `umask 077; rm -rf ${STAGE_DIR}; mkdir -p ${STAGE_DIR}; tar -xf - -C ${STAGE_DIR}`], tar.raw), 'stage');
    };
    return await fn({ inside, stage });
  } finally {
    if (attempted) await must(runWithEnv(process.execPath, [join(root, 'bin/sdlc'), 'recipe', 'destroy', 'mac-docker', '--json']), 'recipe destroy');
  }
}

// Readiness through the existing pr-ready app backend, run in ONE container per repo. Returns Map pr -> verdict.
// pr-ready exits 0 ready, 1 not ready; both carry a JSON verdict on stdout.
export async function containerReadiness(repo, prs, deps = {}) {
  return withContainer(repo, async ({ inside, stage }) => {
    await stage(['bin/lib/pr-ready-app.mjs', 'src/lib/github.js']);
    const out = new Map();
    for (const pr of prs) {
      const r = await inside(['node', `${STAGE_DIR}/bin/lib/pr-ready-app.mjs`, repo, String(pr)]);
      let verdict;
      try { verdict = JSON.parse(r.stdout.trim().split('\n').pop()); } catch { verdict = null; }
      if (!verdict || !Array.isArray(verdict.reasons) || (r.code !== 0 && r.code !== 1)) throw new Error(`readiness for ${repo}#${pr} could not be read (exit ${r.code})`);
      out.set(pr, verdict);
    }
    return out;
  }, deps);
}
