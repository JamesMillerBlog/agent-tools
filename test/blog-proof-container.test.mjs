// Planner tests for JAM-437: Per-workspace attested containers & signed proofs for JamesMillerBlog/blog
// Runs offline with fakes via: node --test test/blog-proof-container.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CID_BLOG = 'a'.repeat(64);
const CID_SHARED = 'b'.repeat(64);
const BASE_SHA = '1'.repeat(40);
const HEAD_SHA = '2'.repeat(40);
const OTHER_HEAD = '3'.repeat(40);
const IMAGE_DIGEST = `sha256:${'c'.repeat(64)}`;
const BLOG_REPO = 'JamesMillerBlog/blog';
const TOOLS_REPO = 'JamesMillerBlog/agent-tools';
const FAKE_TOKEN = 'ghs_fakeBlogScopedToken1234567890';

function resolveFirst(candidates) {
  for (const rel of candidates) {
    const abs = path.resolve(HERE, rel);
    if (fs.existsSync(abs)) return abs;
  }
  return null;
}

async function loadMod(candidates, label) {
  const abs = resolveFirst(candidates);
  if (!abs) {
    assert.fail(`missing module ${label} (searched: ${candidates.join(', ')})`);
  }
  return import(pathToFileURL(abs).href);
}

async function loadAttest() {
  return loadMod(['../src/lib/attest.js', '../../in/attest.js'], 'attest.js');
}

async function loadAttestHost() {
  return loadMod(['../src/lib/attest-host.js', '../../in/attest-host.js'], 'attest-host.js');
}

async function loadWorkspaceContainer() {
  return loadMod(['../src/lib/workspace-container.js'], 'src/lib/workspace-container.js');
}

function makeFakeDockerEnv({ ca, attestMod, certOverride, failAttest = false, failProofContext = false }) {
  const calls = [];
  const files = new Map();
  let removed = [];
  const ephemeral = attestMod.generateKeyPair();

  async function execute(cmd, args, input) {
    calls.push({ cmd, args, input });

    // Host Keychain read for CA private key
    if (cmd === '/usr/bin/security' && args[0] === 'find-generic-password') {
      if (failAttest) throw new Error('keychain item not found');
      return Buffer.from(ca.privatePem, 'utf8').toString('hex');
    }

    // Host token mint
    if (cmd === 'node' && args.includes('token') && args.includes('mint')) {
      const repoIdx = args.indexOf('--repo');
      assert.notEqual(repoIdx, -1, 'token mint must pass --repo');
      return `${FAKE_TOKEN}\n`;
    }

    if (cmd === 'docker') {
      const sub = args[0];
      if (sub === 'image' && args[1] === 'inspect') {
        return `ghcr.io/jamesmillerblog/sdlc-recipe@${IMAGE_DIGEST}\n`;
      }
      if (sub === 'run') {
        return `${CID_BLOG}\n`;
      }
      if (sub === 'rm') {
        removed.push(args[args.length - 1]);
        return `${args[args.length - 1]}\n`;
      }
      if (sub === 'exec') {
        const joined = args.join(' ');
        // Keygen inside container
        if (joined.includes('generateKeyPairSync')) {
          files.set('/run/sdlc/attest.key', ephemeral.privatePem);
          files.set('/run/sdlc/attest.pub', ephemeral.publicB64);
          return ephemeral.publicB64;
        }
        // Atomic secret write to /run/sdlc/<name>
        if (args.includes('write-secret')) {
          const target = args[args.indexOf('write-secret') + 1];
          files.set(`/run/sdlc/${target}`, String(input ?? ''));
          return '';
        }
        // Read files back during preflight
        if (args.includes('cat')) {
          const target = args[args.indexOf('cat') + 1];
          if (target === '/run/sdlc/attest.cert' && certOverride) {
            return JSON.stringify(certOverride);
          }
          if (!files.has(target)) throw new Error(`missing file ${target}`);
          return files.get(target);
        }
        // Init /run/sdlc ownership or tmpfs check
        return '';
      }
    }
    throw new Error(`unexpected command in fake execute: ${cmd} ${args.join(' ')}`);
  }

  async function provisionProofContextFn(input) {
    calls.push({ cmd: 'provisionContractProofContext', args: [input.repo, input.ticket, input.id], input });
    if (failProofContext) throw new Error('contract not approved');
    const ctx = {
      v: 1,
      repo: input.repo,
      image: input.image,
      base: input.base,
      ticket: input.ticket,
    };
    files.set('/run/sdlc/proof-context.json', JSON.stringify(ctx));
    return { provisioned: true, base: input.base, snapshotDigest: 'sha256:' + 'd'.repeat(64) };
  }

  return { calls, files, removed, ephemeral, execute, provisionProofContextFn };
}

test('REQ-BPC-1: creates per-workspace container with tmpfs /run/sdlc bound to target repo and rejects shared container reuse', async () => {
  const attestMod = await loadAttest();
  const attestHostMod = await loadAttestHost();
  const wc = await loadWorkspaceContainer();
  const ca = attestMod.generateKeyPair();
  const now = 1_750_000_000_000;
  const fake = makeFakeDockerEnv({ ca, attestMod });

  const created = await wc.createWorkspaceContainer({
    execute: fake.execute,
    repo: BLOG_REPO,
    ticket: 'JAM-244',
    base: BASE_SHA,
    imageRef: 'ghcr.io/jamesmillerblog/sdlc-recipe:latest',
    sdlcBin: '/opt/sdlc/bin/sdlc',
    provisionAttestationFn: attestHostMod.provisionAttestation,
    provisionProofContextFn: fake.provisionProofContextFn,
    now,
  });

  assert.equal(created.id, CID_BLOG);
  assert.equal(created.repo, BLOG_REPO);
  assert.equal(created.ticket, 'JAM-244');
  assert.equal(created.base, BASE_SHA);
  assert.equal(created.image, IMAGE_DIGEST);

  const runCall = fake.calls.find((c) => c.cmd === 'docker' && c.args[0] === 'run');
  assert.ok(runCall, 'must invoke docker run to create a fresh container');
  const runStr = runCall.args.join(' ');
  assert.match(runStr, /type=tmpfs,destination=\/run\/sdlc/, 'must mount /run/sdlc as tmpfs');
  assert.match(runStr, /sdlc\.ephemeral=true/, 'must label container as ephemeral');
  assert.match(runStr, new RegExp(`sdlc\\.repo=${BLOG_REPO.replace('/', '\\/')}`), 'must label target repo');

  // Verify shared container bound to agent-tools is rejected for blog
  const sharedKey = attestMod.generateKeyPair();
  const wrongCert = attestMod.issueCert({
    caPem: ca.privatePem,
    repo: TOOLS_REPO,
    cid: CID_SHARED,
    pub: sharedKey.publicB64,
    now,
  });
  const sharedFake = makeFakeDockerEnv({ ca, attestMod, certOverride: wrongCert });
  await assert.rejects(
    () => wc.assertContainerBoundToRepo(sharedFake.execute, { id: CID_SHARED, repo: BLOG_REPO }),
    /repo|bound|mismatch|shared|fresh/i,
  );
});

test('REQ-BPC-2: provisions per-container ephemeral key and CA-signed cert bound to (repo, cid, pub) and fails closed without CA', async () => {
  const attestMod = await loadAttest();
  const attestHostMod = await loadAttestHost();
  const ca = attestMod.generateKeyPair();
  const now = 1_750_000_000_000;
  const fake = makeFakeDockerEnv({ ca, attestMod });

  const secretWrite = 'set -eu; cat > /run/sdlc/$1';
  const res = await attestHostMod.provisionAttestation({
    execute: fake.execute,
    id: CID_BLOG,
    repo: BLOG_REPO,
    now,
    secretWrite,
    generate: true,
  });
  assert.equal(res.issued, true);
  assert.ok(Number.isSafeInteger(res.exp));

  const cert = JSON.parse(fake.files.get('/run/sdlc/attest.cert'));
  assert.equal(cert.repo, BLOG_REPO);
  assert.equal(cert.cid, CID_BLOG);
  assert.equal(cert.pub, fake.ephemeral.publicB64);

  // Verify the cert actually produces a valid attestation against the CA anchor
  const block = attestMod.createAttestation({
    keyPem: fake.ephemeral.privatePem,
    cert,
    repo: BLOG_REPO,
    head: HEAD_SHA,
  });
  const verified = attestMod.verifyAttestation({
    body: block,
    repo: BLOG_REPO,
    head: HEAD_SHA,
    author: attestMod.APP_LOGIN,
    at: now + 60_000,
    anchor: ca.publicB64,
  });
  assert.equal(verified.ok, true, verified.message);

  // Missing CA must fail closed when creating a workspace container
  const wc = await loadWorkspaceContainer();
  const noCaFake = makeFakeDockerEnv({ ca, attestMod, failAttest: true });
  await assert.rejects(
    () =>
      wc.createWorkspaceContainer({
        execute: noCaFake.execute,
        repo: BLOG_REPO,
        ticket: 'JAM-244',
        base: BASE_SHA,
        imageRef: 'ghcr.io/jamesmillerblog/sdlc-recipe:latest',
        sdlcBin: '/opt/sdlc/bin/sdlc',
        provisionAttestationFn: attestHostMod.provisionAttestation,
        provisionProofContextFn: noCaFake.provisionProofContextFn,
        now,
      }),
    /attest|CA|Keychain/i,
  );
  assert.deepEqual(noCaFake.removed, [CID_BLOG], 'must tear down container when attestation fails');
});

test('REQ-BPC-3: mints single-repo token via host sdlc token mint --repo and injects via stdin without leaking in argv or return value', async () => {
  const attestMod = await loadAttest();
  const attestHostMod = await loadAttestHost();
  const wc = await loadWorkspaceContainer();
  const ca = attestMod.generateKeyPair();
  const now = 1_750_000_000_000;
  const fake = makeFakeDockerEnv({ ca, attestMod });

  const created = await wc.createWorkspaceContainer({
    execute: fake.execute,
    repo: BLOG_REPO,
    ticket: 'JAM-245',
    base: BASE_SHA,
    imageRef: 'ghcr.io/jamesmillerblog/sdlc-recipe:latest',
    sdlcBin: '/opt/sdlc/bin/sdlc',
    provisionAttestationFn: attestHostMod.provisionAttestation,
    provisionProofContextFn: fake.provisionProofContextFn,
    now,
  });

  const mintCall = fake.calls.find(
    (c) => c.cmd === 'node' && c.args.includes('token') && c.args.includes('mint'),
  );
  assert.ok(mintCall, 'must call host sdlc token mint');
  assert.equal(mintCall.args[mintCall.args.indexOf('--repo') + 1], BLOG_REPO);
  assert.ok(mintCall.args.includes('--raw'), 'must pass --raw to token mint');

  // Token must be written into /run/sdlc/token via stdin, never in docker run argv
  assert.equal(fake.files.get('/run/sdlc/token')?.trim(), FAKE_TOKEN);
  for (const call of fake.calls) {
    assert.ok(!call.args.join(' ').includes(FAKE_TOKEN), 'token must never appear in command argv');
  }
  assert.ok(!JSON.stringify(created).includes(FAKE_TOKEN), 'raw token must never be returned');
});

test('REQ-BPC-4: provisions proof-context.json directly into fresh container for target repo without swap-proof-context', async () => {
  const attestMod = await loadAttest();
  const attestHostMod = await loadAttestHost();
  const wc = await loadWorkspaceContainer();
  const ca = attestMod.generateKeyPair();
  const now = 1_750_000_000_000;
  const fake = makeFakeDockerEnv({ ca, attestMod });

  await wc.createWorkspaceContainer({
    execute: fake.execute,
    repo: BLOG_REPO,
    ticket: 'JAM-244',
    base: BASE_SHA,
    imageRef: 'ghcr.io/jamesmillerblog/sdlc-recipe:latest',
    sdlcBin: '/opt/sdlc/bin/sdlc',
    provisionAttestationFn: attestHostMod.provisionAttestation,
    provisionProofContextFn: fake.provisionProofContextFn,
    now,
  });

  const ctxCall = fake.calls.find((c) => c.cmd === 'provisionContractProofContext');
  assert.ok(ctxCall, 'must call provisionContractProofContext');
  assert.equal(ctxCall.input.repo, BLOG_REPO);
  assert.equal(ctxCall.input.ticket, 'JAM-244');
  assert.equal(ctxCall.input.id, CID_BLOG);
  assert.equal(ctxCall.input.base, BASE_SHA);
  assert.equal(ctxCall.input.image, IMAGE_DIGEST);

  const ctx = JSON.parse(fake.files.get('/run/sdlc/proof-context.json'));
  assert.equal(ctx.repo, BLOG_REPO);
  assert.equal(ctx.ticket, 'JAM-244');
  assert.ok(
    !fake.calls.some((c) => c.args.join(' ').includes('swap-proof-context')),
    'must not invoke swap-proof-context.mjs',
  );
});

test('REQ-BPC-5: helium-contained-publish-blog.py defaults to enrolled mode, uses per-workspace container lifecycle, and runs sdlc proof run + sdlc pr open --proof', async () => {
  const scriptPath = resolveFirst([
    '../scripts/helium-contained-publish-blog.py',
    '../bin/helium-contained-publish-blog.py',
    '../../in/helium-contained-publish-blog.py',
  ]);
  assert.ok(scriptPath, 'helium-contained-publish-blog.py must exist');
  const src = fs.readFileSync(scriptPath, 'utf8');

  assert.ok(
    !src.includes("DEFAULT_CONTAINER = 'orca-mac-docker-computer'"),
    'must not default to shared container orca-mac-docker-computer',
  );
  assert.match(src, /default=['"]enrolled['"]/, 'must default --mode to enrolled');
  assert.match(src, /sdlc-workspace-container\.mjs/, 'must invoke workspace container lifecycle helper');
  assert.match(src, /\/run\/sdlc\/token/, 'must read token from container tmpfs /run/sdlc/token');
  assert.match(src, /['"]proof['"],\s*['"]run['"]/, 'enrolled mode must execute sdlc proof run');
  assert.match(src, /['"]pr['"],\s*['"]open['"]/, 'enrolled mode must execute sdlc pr open');
  assert.match(src, /--proof/, 'enrolled mode must pass --proof to sdlc pr open');
  assert.match(src, /finally:/, 'must tear down container in a finally block');
});

test('REQ-BPC-6: teardown always removes ephemeral container on provisioning failure and is idempotent', async () => {
  const attestMod = await loadAttest();
  const attestHostMod = await loadAttestHost();
  const wc = await loadWorkspaceContainer();
  const ca = attestMod.generateKeyPair();
  const now = 1_750_000_000_000;

  // Fail during proof-context step -> must still remove container
  const fake = makeFakeDockerEnv({ ca, attestMod, failProofContext: true });
  await assert.rejects(
    () =>
      wc.createWorkspaceContainer({
        execute: fake.execute,
        repo: BLOG_REPO,
        ticket: 'JAM-244',
        base: BASE_SHA,
        imageRef: 'ghcr.io/jamesmillerblog/sdlc-recipe:latest',
        sdlcBin: '/opt/sdlc/bin/sdlc',
        provisionAttestationFn: attestHostMod.provisionAttestation,
        provisionProofContextFn: fake.provisionProofContextFn,
        now,
      }),
    /contract not approved/,
  );
  assert.deepEqual(fake.removed, [CID_BLOG]);

  // Direct teardown call is idempotent even if docker rm reports No such container
  const idempotentExec = async (cmd, args) => {
    assert.equal(cmd, 'docker');
    assert.deepEqual(args, ['rm', '-f', CID_BLOG]);
    throw new Error('Error response from daemon: No such container');
  };
  await assert.doesNotReject(() => wc.teardownWorkspaceContainer({ execute: idempotentExec, id: CID_BLOG }));
});

test('REQ-BPC-7: blog gate verifyAttestation accepts valid blog cert and rejects missing, non-bot, cross-repo agent-tools replay, wrong head, expired cert, and missing anchor', async () => {
  const attestMod = await loadAttest();
  const ca = attestMod.generateKeyPair();
  const blogKey = attestMod.generateKeyPair();
  const toolsKey = attestMod.generateKeyPair();
  const now = 1_750_000_000_000;

  const blogCert = attestMod.issueCert({
    caPem: ca.privatePem,
    repo: BLOG_REPO,
    cid: CID_BLOG,
    pub: blogKey.publicB64,
    now,
    ttl: 3600,
  });
  const blogBlock = attestMod.createAttestation({
    keyPem: blogKey.privatePem,
    cert: blogCert,
    repo: BLOG_REPO,
    head: HEAD_SHA,
  });

  // 1. Valid blog attestation passes
  const ok = attestMod.verifyAttestation({
    body: `## Summary\nBlog change\n\n${blogBlock}`,
    repo: BLOG_REPO,
    head: HEAD_SHA,
    author: attestMod.APP_LOGIN,
    at: now + 60_000,
    anchor: ca.publicB64,
  });
  assert.equal(ok.ok, true, ok.message);

  // 2. Missing attestation block fails
  const missing = attestMod.verifyAttestation({
    body: '## Summary\nDirect PR with no attestation',
    repo: BLOG_REPO,
    head: HEAD_SHA,
    author: attestMod.APP_LOGIN,
    at: now + 60_000,
    anchor: ca.publicB64,
  });
  assert.equal(missing.ok, false);
  assert.match(missing.message, /no container attestation/i);

  // 3. Non-bot author fails
  const nonBot = attestMod.verifyAttestation({
    body: blogBlock,
    repo: BLOG_REPO,
    head: HEAD_SHA,
    author: 'JamesMillerBlog',
    at: now + 60_000,
    anchor: ca.publicB64,
  });
  assert.equal(nonBot.ok, false);
  assert.match(nonBot.message, /author must be/i);

  // 4. Cross-repo replay: agent-tools cert presented on blog PR fails
  const toolsCert = attestMod.issueCert({
    caPem: ca.privatePem,
    repo: TOOLS_REPO,
    cid: CID_SHARED,
    pub: toolsKey.publicB64,
    now,
    ttl: 3600,
  });
  const toolsBlock = attestMod.createAttestation({
    keyPem: toolsKey.privatePem,
    cert: toolsCert,
    repo: TOOLS_REPO,
    head: HEAD_SHA,
  });
  const crossRepo = attestMod.verifyAttestation({
    body: toolsBlock,
    repo: BLOG_REPO,
    head: HEAD_SHA,
    author: attestMod.APP_LOGIN,
    at: now + 60_000,
    anchor: ca.publicB64,
  });
  assert.equal(crossRepo.ok, false);
  assert.match(crossRepo.message, /repository mismatch/i);

  // 5. Wrong head SHA fails
  const wrongHead = attestMod.verifyAttestation({
    body: blogBlock,
    repo: BLOG_REPO,
    head: OTHER_HEAD,
    author: attestMod.APP_LOGIN,
    at: now + 60_000,
    anchor: ca.publicB64,
  });
  assert.equal(wrongHead.ok, false);
  assert.match(wrongHead.message, /different head commit/i);

  // 6. Expired cert fails
  const expired = attestMod.verifyAttestation({
    body: blogBlock,
    repo: BLOG_REPO,
    head: HEAD_SHA,
    author: attestMod.APP_LOGIN,
    at: now + 3601 * 1000,
    anchor: ca.publicB64,
  });
  assert.equal(expired.ok, false);
  assert.match(expired.message, /not valid at the PR update time/i);

  // 7. Missing trust anchor fails closed
  const noAnchor = attestMod.verifyAttestation({
    body: blogBlock,
    repo: BLOG_REPO,
    head: HEAD_SHA,
    author: attestMod.APP_LOGIN,
    at: now + 60_000,
    anchor: '',
  });
  assert.equal(noAnchor.ok, false);
  assert.match(noAnchor.message, /trust anchor.*missing/i);
});
