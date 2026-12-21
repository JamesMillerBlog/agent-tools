// @ts-check
import { spawnSync } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const script = new URL('../bin/publish-pr-artifacts.sh', import.meta.url).pathname
const URL_OK = 'https://github.com/owner/repo/pull/7'
const HEAD = 'a'.repeat(40)
/** @type {string} */ let root
/** @type {string} */ let proofs
/** @type {string} */ let log

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'sdlc-art-'))
  proofs = join(root, 'proofs')
  log = join(root, 'gh.log')
  await mkdir(proofs)
  await mkdir(join(root, 'bin'))
  // Fake gh records its argv and the report body it was given; fails on demand.
  await writeFile(join(root, 'bin/gh'), `#!/bin/sh
printf '%s\\n' "$*" >> "${log}"
while [ $# -gt 0 ]; do [ "$1" = --body-file ] && cp "$2" "${root}/report.md"; shift; done
[ -z "$FAKE_GH_FAIL" ] || exit 1
`)
  await chmod(join(root, 'bin/gh'), 0o755)
})
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

/** @param {string[]} args @param {Record<string, string>} [extra] */
function run(args, extra = {}) {
  return spawnSync('bash', [script, ...args], { encoding: 'utf8', env: { PATH: `${join(root, 'bin')}:${process.env.PATH}`, ...extra } })
}
const gh = async () => (await readFile(log, 'utf8').catch(() => '')).trim()

describe('JAM-355 PR artifact publisher', () => {
  it('publishes one artifact bound to the head commit with attachments, exit 0', async () => {
    await writeFile(join(proofs, 'proof.md'), '# result\nexit 0\n')
    await writeFile(join(proofs, 'shot.png'), 'png')
    const result = run([URL_OK, HEAD, proofs])
    expect(result.status).toBe(0)
    const call = await gh()
    expect(call).toContain(`pr-artifact publish ${URL_OK} --name sdlc-proofs --body-file`)
    expect(call).toContain(`--commit ${HEAD}`)
    expect(call).toContain(`--attach ${join(proofs, 'shot.png')}`)
    const report = await readFile(join(root, 'report.md'), 'utf8')
    expect(report).toContain('## proof.md')
    expect(report).toContain('![shot.png](./shot.png)')
  })

  it('never publishes HTML and skips unsafe names, links and empty files', async () => {
    await writeFile(join(proofs, 'a.html'), '<script>1</script>')
    await writeFile(join(proofs, '-rf'), 'x')
    await writeFile(join(proofs, 'empty.md'), '')
    await symlink('/etc/hosts', join(proofs, 'link.md'))
    const result = run([URL_OK, HEAD, proofs])
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('nothing to publish')
    expect(await gh()).toBe('')
  })

  it.each(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'mp4', 'mov', 'webm', 'PNG'])('attaches supported .%s media without treating bytes as report markup', async extension => {
    const name = `media.${extension}`
    await writeFile(join(proofs, name), 'MEDIA_BYTES_SENTINEL')
    const result = run([URL_OK, HEAD, proofs])
    expect(result.status).toBe(0)
    expect(await gh()).toContain(`--attach ${join(proofs, name)}`)
    const report = await readFile(join(root, 'report.md'), 'utf8')
    expect(report).toContain(`./${name}`)
    expect(report).not.toContain('MEDIA_BYTES_SENTINEL')
  })

  it('omits machine JSON and all unsupported attachments while preserving unfenced summary and one proof', async () => {
    const table = '| Requirement | PASS/FAIL | Signed record |\n| --- | --- | --- |\n| Check | PASS | record abc123 |\n'
    await writeFile(join(proofs, 'summary-7.md'), table)
    await writeFile(join(proofs, 'proof.md'), 'real check exit 0\n')
    for (const extension of ['json', 'JSON', 'csv', 'zip', 'bin', 'pdf']) {
      await writeFile(join(proofs, `record.${extension}`), 'MACHINE_RECORD_BYTES_SENTINEL'.repeat(100))
    }
    const result = run([URL_OK, HEAD, proofs])
    expect(result.status).toBe(0)
    expect(await gh()).not.toContain('--attach')
    const report = await readFile(join(root, 'report.md'), 'utf8')
    expect(report).toContain(table)
    expect(report.indexOf(table)).toBeLessThan(report.indexOf('## proof.md'))
    expect(report).toContain('````text\nreal check exit 0')
    expect(report).not.toContain('MACHINE_RECORD_BYTES_SENTINEL')
    expect(report).not.toMatch(/record\.(?:json|JSON|csv|zip|bin|pdf)/)
    expect(result.stdout).toContain('published 2 proof(s)')
  })

  it('unsupported-only directory is clean no-op and never invokes publisher', async () => {
    await writeFile(join(proofs, 'record.json'), '{"sig":"not-publicly-attached"}')
    const result = run([URL_OK, HEAD, proofs])
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('nothing to publish')
    expect(await gh()).toBe('')
  })

  it('missing proof directory is a clean no-op', async () => {
    expect(run([URL_OK, HEAD, join(root, 'none')]).status).toBe(0)
    expect(await gh()).toBe('')
  })

  it.each([
    [['http://github.com/o/r/pull/1', HEAD]], [['https://github.com/o/r/pull/1;x', HEAD]],
    [[URL_OK, 'HEAD']], [[URL_OK, 'abc123']], [[URL_OK]],
  ])('rejects invalid input %j with exit 2 and publishes nothing', async args => {
    await writeFile(join(proofs, 'proof.md'), 'x')
    expect(run([...args, proofs].slice(0, args.length === 1 ? 2 : 3)).status).toBe(2)
    expect(await gh()).toBe('')
  })

  it('publish failure is exit 1 and prints no proof content', async () => {
    await writeFile(join(proofs, 'proof.md'), 'SECRET_SENTINEL')
    const result = run([URL_OK, HEAD, proofs], { FAKE_GH_FAIL: '1' })
    expect(result.status).toBe(1)
    expect(result.stdout + result.stderr).not.toContain('SECRET_SENTINEL')
  })

  describe('summary-*.md is inlined as real Markdown above the fenced sections', () => {
    const table = '| Requirement | Proof | PASS/FAIL | How verified |\n| --- | --- | --- | --- |\n| Do the thing | record | PASS | cmd |\n'
    it('puts the unfenced summary at the top and keeps other files fenced', async () => {
      await writeFile(join(proofs, 'a-proof.md'), '# evidence\n')
      await writeFile(join(proofs, 'summary-7.md'), table)
      const result = run([URL_OK, HEAD, proofs])
      expect(result.status).toBe(0)
      const report = await readFile(join(root, 'report.md'), 'utf8')
      const summaryAt = report.indexOf('| Requirement | Proof |')
      expect(summaryAt).toBeGreaterThan(-1)
      expect(summaryAt).toBeLessThan(report.indexOf('## a-proof.md'))
      expect(report).not.toContain('## summary-7.md')
      expect(report).not.toMatch(/````text\n\| Requirement/)
      expect(report).toMatch(/## a-proof\.md\n\n````text\n# evidence/)
      expect(result.stdout).toContain('published 2 proof(s)')
    })
    it('a summary-looking file with raw HTML or images stays fenced', async () => {
      await writeFile(join(proofs, 'summary-8.md'), '<img src=x onerror=1>\n')
      await writeFile(join(proofs, 'summary-9.md'), '![x](https://example.test/p.png)\n')
      expect(run([URL_OK, HEAD, proofs]).status).toBe(0)
      const report = await readFile(join(root, 'report.md'), 'utf8')
      expect(report).toMatch(/## summary-8\.md\n\n````text\n<img/)
      expect(report).toMatch(/## summary-9\.md\n\n````text\n!\[x\]/)
    })
    it('keeps details/summary tags and fenced raw output (even with < inside) as real markdown', async () => {
      const body = `${table}\n<details>\n<summary>REQ-A-01: command and output</summary>\n\n\`\`\`\`text\n<b>raw</b> & output\n\`\`\`\`\n\n</details>\n`
      await writeFile(join(proofs, 'summary-7.md'), body)
      expect(run([URL_OK, HEAD, proofs]).status).toBe(0)
      const report = await readFile(join(root, 'report.md'), 'utf8')
      expect(report).toContain('<details>\n<summary>REQ-A-01: command and output</summary>')
      expect(report).toContain('<b>raw</b> & output')
      expect(report).not.toContain('## summary-7.md')
    })
    it('other HTML outside fences, or an unclosed fence, keeps the file fenced', async () => {
      await writeFile(join(proofs, 'summary-8.md'), `${table}\n<details onclick=x>\n`)
      await writeFile(join(proofs, 'summary-9.md'), `${table}\n\`\`\`\`text\n<details>\n`)
      expect(run([URL_OK, HEAD, proofs]).status).toBe(0)
      const report = await readFile(join(root, 'report.md'), 'utf8')
      expect(report).toMatch(/## summary-8\.md\n\n````text\n\| Requirement/)
      expect(report).toMatch(/## summary-9\.md\n\n````text\n\| Requirement/)
    })
    it('unsafe summary names are skipped', async () => {
      await writeFile(join(proofs, 'summary-x y.md'), table)
      await writeFile(join(proofs, 'summary-;x.md'), table)
      const result = run([URL_OK, HEAD, proofs])
      expect(result.stdout).toContain('nothing to publish')
      expect(await gh()).toBe('')
    })
    it('no summary file leaves the report exactly as before', async () => {
      await writeFile(join(proofs, 'proof.md'), '# result\nexit 0\n')
      expect(run([URL_OK, HEAD, proofs]).status).toBe(0)
      const report = await readFile(join(root, 'report.md'), 'utf8')
      expect(report).toBe('# SDLC proofs\n\nPublished from CI for commit `aaaaaaaaaaaa`.\n\n## proof.md\n\n````text\n# result\nexit 0\n\n````\n\n')
    })
  })

  it('workflow patch is a valid admin handoff: head-bound, same-repo only, no untrusted interpolation', async () => {
    const text = await readFile(new URL('../patches/cp5/pr-artifacts.yml.txt', import.meta.url), 'utf8')
    expect(text).toContain('github.event.pull_request.head.sha')
    expect(text).toContain('head.repo.full_name == github.repository')
    expect(text).toContain('bin/publish-pr-artifacts.sh')
    // PR-controlled values reach shell only through env:, never inside run:.
    const runBlocks = text.split(/^\s+run: \|$/m).slice(1).map(block => block.split(/^\s+- name:/m)[0])
    for (const block of runBlocks) expect(block).not.toMatch(/\$\{\{/)
    // No YAML parser in the toolchain: check the top-level keys and indentation consistency instead.
    expect(text).toMatch(/^name: /m)
    expect(text).toMatch(/^jobs:\n  publish:\n/m)
    expect(text).not.toContain('\t')
  })
})
