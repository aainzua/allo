#!/usr/bin/env node

import { readFile } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import manifest from '../package.json' with { type: 'json' }
import { AlloError, connectionResolver, loadConnections, loadProfile, parseJson, profileCommand } from './profile.js'

const usage = [
  'allo setup [--replace]',
  'allo skills install <directory> [--replace]',
  'allo discover',
  'allo describe <operation|service> <name>',
  'allo call <operation> [--input <json> | --input-file <path>]',
  'allo snapshot export <file>',
  'allo snapshot restore <file> [--to <directory>]',
  'allo login <connection> --email <email> [--token-file <path>]',
  'allo status <connection>',
  'allo logout <connection>',
  'allo profile list | set <name> <path> | remove <name>',
  'allo catalog list | add <name> <source> [--credential-env <variable>] | remove <name>',
  'allo plugin list | search [query] | add <plugin> [--release <version>] | update <plugin> | remove <plugin>',
]

function argumentsFor(argv) {
  try {
    return parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        profile: { type: 'string' },
        connections: { type: 'string' },
        'map-connection': { type: 'string', multiple: true },
        input: { type: 'string' },
        'input-file': { type: 'string' },
        to: { type: 'string' },
        email: { type: 'string' },
        'token-file': { type: 'string' },
        'credential-env': { type: 'string' },
        release: { type: 'string' },
        replace: { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
        version: { type: 'boolean', short: 'v' },
      },
    })
  } catch (error) {
    throw new AlloError('invalid_arguments', error.message, { usage })
  }
}

async function readStdin() {
  if (process.stdin.isTTY) return ''
  const chunks = []
  for await (const chunk of process.stdin) chunks.push(chunk)
  return Buffer.concat(chunks).toString('utf8')
}

async function readInput(file, inline) {
  if (inline !== undefined) return parseJson(inline, '--input')
  if (file !== undefined) return parseJson(await readFile(file, 'utf8'), file)
  const source = await readStdin()
  return source.trim() ? parseJson(source, 'stdin') : {}
}

async function run(argv) {
  const { values, positionals } = argumentsFor(argv)
  const [command, kind, name, source] = positionals
  if (values.version) return { version: manifest.version }
  if (values.help || !command) {
    return { usage, options: ['--profile <path|name>', '--connections <path>', '--map-connection <profile-name>=<local-name>'] }
  }

  const setupCmd = command === 'setup' && positionals.length === 1
  const skills = command === 'skills' && kind === 'install' && positionals.length === 3
  const discover = command === 'discover' && positionals.length === 1
  const describe = command === 'describe' && ['operation', 'service'].includes(kind) && positionals.length === 3
  const call = command === 'call' && positionals.length === 2
  const account = ['login', 'status', 'logout'].includes(command) && positionals.length === 2
  const login = account && command === 'login'
  const snapshot = command === 'snapshot' && ['export', 'restore'].includes(kind) && positionals.length === 3
  const profileCmd = command === 'profile' && positionals.length === ({ list: 2, set: 4, remove: 3 })[kind]
  const catalog = command === 'catalog' && positionals.length === ({ list: 2, add: 4, remove: 3 })[kind]
  const plugin = command === 'plugin' && (kind === 'search'
    ? positionals.length <= 3
    : positionals.length === ({ list: 2, add: 3, update: 3, remove: 3 })[kind])
  if ((!setupCmd && !skills && !discover && !describe && !call && !snapshot && !account && !profileCmd && !catalog && !plugin) ||
      (values['credential-env'] !== undefined && !(catalog && kind === 'add')) ||
      (values.release !== undefined && !(plugin && kind === 'add')) ||
      (values.replace !== undefined && !setupCmd && !skills) ||
      ((setupCmd || skills) && (values.profile !== undefined || values.connections !== undefined || values['map-connection'])) ||
      ((catalog || plugin) && (values.connections !== undefined || values['map-connection'])) ||
      (profileCmd && (values.profile !== undefined || values.connections !== undefined || values['map-connection'])) ||
      ((values.input !== undefined || values['input-file'] !== undefined) && !call) ||
      (values.input !== undefined && values['input-file'] !== undefined) ||
      ((values.email !== undefined || values['token-file'] !== undefined) && !login) ||
      (login && !values.email?.trim()) ||
      (values.to !== undefined && !(snapshot && kind === 'restore')) ||
      (snapshot && (values['map-connection'] || (kind === 'restore' && values.profile)))) {
    throw new AlloError('invalid_arguments', 'Invalid command or options', { usage })
  }

  if (setupCmd) {
    const { setup } = await import('./setup.js')
    return setup({ replace: values.replace })
  }
  if (skills) {
    const { installSkills } = await import('./skills.js')
    return installSkills(name, { replace: values.replace })
  }
  if (profileCmd) {
    return profileCommand(kind, name, source)
  }
  if (snapshot) {
    const { exportSnapshot, restoreSnapshot } = await import('./snapshot.js')
    if (kind === 'export') return exportSnapshot(await loadProfile(values.profile), name)
    return restoreSnapshot(name, values.to, await loadConnections(values.connections))
  }
  if (catalog || plugin) {
    const profile = await loadProfile(values.profile)
    const { catalogCommand, pluginCommand } = await import('./catalog.js')
    return catalog
      ? catalogCommand(profile, kind, name, source, values['credential-env'])
      : pluginCommand(profile, kind, name, values.release)
  }

  const mappings = new Map()
  for (const mapping of values['map-connection'] ?? []) {
    const [source, target, extra] = mapping.split('=')
    if (!source || !target || extra !== undefined || mappings.has(source)) {
      throw new AlloError('invalid_connection_mapping', 'Use --map-connection <profile-name>=<local-name> once per connection')
    }
    mappings.set(source, target)
  }
  const profile = await loadProfile(values.profile)
  const local = await loadConnections(values.connections)
  const input = call ? await readInput(values['input-file'], values.input) : undefined
  const { boot } = await import('./runtime.js')
  const runtime = await boot(profile, connectionResolver(profile, local, mappings))
  try {
    if (discover) return runtime.discover()
    if (describe) return runtime.describe(kind, name)
    if (account) {
      const provider = runtime.account(kind)
      if (!login) return await provider[command]()
      const file = values['token-file']
      const token = (file === undefined ? await readStdin() : await readFile(file, 'utf8')).trim()
      if (!token) throw new AlloError('credentials_missing', 'Provide the API token on stdin or through --token-file')
      return await provider.login(values.email.trim(), token)
    }
    return await runtime.call(kind, input)
  } finally {
    await runtime.close()
  }
}

// Reserve stdout for the CLI response, including when plugin code logs to stdout.
const writeResponse = process.stdout.write.bind(process.stdout)
process.stdout.write = process.stderr.write.bind(process.stderr)
let response
try {
  const result = await run(process.argv.slice(2))
  response = JSON.stringify({ ok: true, result })
} catch (cause) {
  process.exitCode = 1
  const error = cause instanceof AlloError
    ? { code: cause.code, message: cause.message, details: cause.details }
    : { code: 'command_failed', message: String(cause?.message ?? cause) }
  try {
    response = JSON.stringify({ ok: false, error })
  } catch {
    response = JSON.stringify({ ok: false, error: { code: 'command_failed', message: error.message } })
  }
}
writeResponse(response + '\n')
