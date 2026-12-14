import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url))

async function run(args, env) {
  const child = spawn(process.execPath, [cli, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  let stdout = ''
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk })
  const [code] = await once(child, 'close')
  const response = JSON.parse(stdout)
  assert.equal(code, response.ok ? 0 : 1)
  return response
}

const statuses = result => result.skills.flatMap(skill => skill.links.map(link => link.status))

test('setup links the bundled skill idempotently and backs up conflicts on --replace', async t => {
  const home = await mkdtemp(join(tmpdir(), 'allo-setup-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const bin = join(home, 'bin')
  await mkdir(bin)
  const env = { ...process.env, HOME: home, USERPROFILE: home, ALLO_PROFILES: join(home, 'profiles.json'), PATH: bin }

  // Cursor is installed; Gemini and the others are not.
  await mkdir(join(home, '.cursor'))
  // A stale copy already sits in one harness directory.
  await mkdir(join(home, '.claude', 'skills', 'allo'), { recursive: true })
  await writeFile(join(home, '.claude', 'skills', 'allo', 'SKILL.md'), 'stale')

  const first = await run(['setup'], env)
  assert.equal(first.ok, true)
  assert.deepEqual(first.result.skills.map(skill => skill.name), ['allo'])
  assert.equal(statuses(first.result).filter(status => status === 'conflict').length, 1)
  assert.equal(first.result.cli.onPath, false)
  assert.equal(first.result.ready, false)
  assert.ok(first.result.next.some(step => step.includes('npm link')))
  assert.ok(first.result.next.some(step => step.includes('--replace')))
  assert.match(await readFile(join(home, '.agents', 'skills', 'allo', 'SKILL.md'), 'utf8'), /name: allo/)

  const replaced = await run(['setup', '--replace'], env)
  assert.deepEqual(replaced.result.harnesses, ['shared (.agents)', 'Claude Code', 'Codex', 'GitHub Copilot', 'Cursor'])
  assert.deepEqual(statuses(replaced.result).sort(), ['replaced', 'unchanged', 'unchanged', 'unchanged', 'unchanged'])
  assert.match(await readFile(join(home, '.cursor', 'skills', 'allo', 'SKILL.md'), 'utf8'), /name: allo/)
  await assert.rejects(readFile(join(home, '.gemini', 'skills', 'allo', 'SKILL.md')), { code: 'ENOENT' })
  assert.match(await readFile(join(home, '.claude', 'skills', 'allo', 'SKILL.md'), 'utf8'), /name: allo/)
  const [backup] = await readdir(join(home, '.agents', 'skill-backups'))
  assert.equal(await readFile(join(home, '.agents', 'skill-backups', backup, '.claude', 'skills', 'allo', 'SKILL.md'), 'utf8'), 'stale')

  const again = await run(['setup'], env)
  assert.ok(statuses(again.result).every(status => status === 'unchanged'))

  // Installing Gemini later and re-running setup links it there too.
  await mkdir(join(home, '.gemini'))
  const gemini = await run(['setup'], env)
  assert.deepEqual(gemini.result.harnesses.slice(-4), ['Gemini CLI', 'Antigravity', 'Antigravity CLI', 'Cursor'])
  assert.match(await readFile(join(home, '.gemini', 'config', 'skills', 'allo', 'SKILL.md'), 'utf8'), /name: allo/)
  await run(['setup'], env)
  const manifest = JSON.parse(await readFile(join(home, '.gemini', 'config', 'skills.json'), 'utf8'))
  assert.equal(manifest.entries.filter(entry => entry.path === '~/.agents/skills').length, 1)
})

test('skills install links any directory of skills and rejects an empty one', async t => {
  const home = await mkdtemp(join(tmpdir(), 'allo-skills-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const env = { ...process.env, HOME: home, USERPROFILE: home }
  const source = join(home, 'repo', '.agents', 'skills')
  await mkdir(join(source, 'demo'), { recursive: true })
  await mkdir(join(source, 'not-a-skill'))
  await writeFile(join(source, 'demo', 'SKILL.md'), '---\nname: demo\n---\n')

  const installed = await run(['skills', 'install', source], env)
  assert.deepEqual(installed.result.skills.map(skill => skill.name), ['demo'])
  assert.equal(installed.result.conflicts, 0)
  assert.equal(await readFile(join(home, '.codex', 'skills', 'demo', 'SKILL.md'), 'utf8'), '---\nname: demo\n---\n')

  const empty = await run(['skills', 'install', join(home, 'repo')], env)
  assert.equal(empty.error.code, 'skills_not_found')
  const extra = await run(['setup', '--profile', 'x'], env)
  assert.equal(extra.error.code, 'invalid_arguments')
})
