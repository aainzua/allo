import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url))

async function run(cwd, args, env, input) {
  const child = spawn(process.execPath, [cli, ...args], { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] })
  let stdout = ''
  let stderr = ''
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk })
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
  child.stdin.end(input)
  const [code] = await once(child, 'close')
  const response = JSON.parse(stdout)
  assert.equal(code, response.ok ? 0 : 1, stderr)
  return { ...response, stderr }
}

test('registers named global profiles and accepts inline --input JSON on call', async t => {
  const workspace = await mkdtemp(join(tmpdir(), 'allo-profile-'))
  t.after(() => rm(workspace, { recursive: true, force: true }))

  const profilesFile = join(workspace, 'profiles.json')
  const connectionsFile = join(workspace, 'connections.json')
  await writeFile(connectionsFile, '{}')
  const env = { ...process.env, ALLO_PROFILES: profilesFile }

  const pluginDir = join(workspace, 'plug')
  const otherDir = join(workspace, 'elsewhere')
  await import('node:fs/promises').then(fs => Promise.all([
    fs.mkdir(pluginDir, { recursive: true }),
    fs.mkdir(otherDir, { recursive: true }),
  ]))

  const profilePath = join(pluginDir, 'demo.local.json')
  await writeFile(join(pluginDir, 'echo.ts'), `
export default {
  inject: ['allo'],
  apply(ctx) {
    ctx.get('allo').operation(ctx, {
      name: 'demo.echo',
      description: 'Echo value',
      inputSchema: { type: 'object', properties: { value: { type: 'string' } }, required: ['value'], additionalProperties: false },
      resultSchema: { type: 'string' },
    }, ({ value }) => value.toUpperCase())
  },
}
`)
  await writeFile(profilePath, JSON.stringify({ plugins: ['./echo.ts'] }))

  // Empty list initially.
  const empty = await run(otherDir, ['profile', 'list'], env)
  assert.deepEqual(empty.result.profiles, [])

  // Register alias.
  const set = await run(otherDir, ['profile', 'set', 'demo-profile', profilePath], env)
  const expectedReal = await realpath(profilePath)
  assert.deepEqual(set.result, { name: 'demo-profile', path: expectedReal })

  const listed = await run(otherDir, ['profile', 'list'], env)
  assert.deepEqual(listed.result.profiles, [{ name: 'demo-profile', path: expectedReal, exists: true }])

  // Resolve by alias from another directory and call with inline --input.
  await writeFile(join(otherDir, 'demo-profile'), '{"plugins":[]}')
  const discovered = await run(otherDir, ['discover', '--profile', 'demo-profile', '--connections', connectionsFile], env)
  assert.equal(discovered.result.profile, expectedReal)
  assert.deepEqual(discovered.result.operations.map(op => op.name), ['demo.echo'])
  const explicit = await run(otherDir, ['discover', '--profile', './demo-profile', '--connections', connectionsFile], env)
  assert.deepEqual(explicit.result.operations, [])

  const called = await run(otherDir, [
    'call', 'demo.echo', '--profile', 'demo-profile', '--connections', connectionsFile, '--input', '{"value":"hi"}',
  ], env)
  assert.equal(called.result, 'HI')

  // Reject combining --input and --input-file.
  const inputFile = join(workspace, 'in.json')
  await writeFile(inputFile, '{"value":"hi"}')
  const both = await run(otherDir, [
    'call', 'demo.echo', '--profile', 'demo-profile', '--input', '{"value":"hi"}', '--input-file', inputFile,
  ], env)
  assert.equal(both.error.code, 'invalid_arguments')

  // Missing allo.json reports registered profile names.
  const noDefault = await run(otherDir, ['discover'], env)
  assert.equal(noDefault.error.code, 'profile_not_found')
  assert.deepEqual(noDefault.error.details.registered, ['demo-profile'])

  // Unknown alias reports registered profile names.
  const missing = await run(otherDir, ['discover', '--profile', 'unknown-alias'], env)
  assert.equal(missing.error.code, 'profile_not_found')
  assert.deepEqual(missing.error.details.registered, ['demo-profile'])

  // Remove alias.
  const removed = await run(otherDir, ['profile', 'remove', 'demo-profile'], env)
  assert.deepEqual(removed.result, { name: 'demo-profile', removed: true })
  const afterRemove = await run(otherDir, ['profile', 'list'], env)
  assert.deepEqual(afterRemove.result.profiles, [])
})
