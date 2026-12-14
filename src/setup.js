import { access, realpath } from 'node:fs/promises'
import { delimiter, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import semver from 'semver'
import manifest from '../package.json' with { type: 'json' }
import { profileCommand } from './profile.js'
import { installSkills } from './skills.js'

const root = fileURLToPath(new URL('../', import.meta.url))
const bundledSkills = join(root, '.agents', 'skills')

const exists = path => access(path).then(() => true, () => false)

// Find the first `allo` on PATH and whether it runs this installation.
async function locateCli() {
  const self = await realpath(join(root, 'src', 'cli.js'))
  const names = process.platform === 'win32' ? ['allo.cmd', 'allo.ps1', 'allo'] : ['allo']
  for (const dir of (process.env.PATH ?? '').split(delimiter).filter(Boolean)) {
    for (const name of names) {
      const path = join(dir, name)
      if (!await exists(path)) continue
      // npm puts Windows shims next to `node_modules`; POSIX bins are symlinks to the script.
      const target = process.platform === 'win32'
        ? join(dir, 'node_modules', 'allo', 'src', 'cli.js')
        : path
      const resolved = await realpath(target).catch(() => undefined)
      return { onPath: true, path, current: resolved === self }
    }
  }
  return { onPath: false, current: false }
}

/** Idempotently prepare this machine for Allo and report what still needs a person. */
export async function setup({ replace = false } = {}) {
  const required = manifest.engines.node
  const node = { version: process.versions.node, required, ok: semver.satisfies(process.versions.node, required) }
  const cli = await locateCli()
  const skills = await installSkills(bundledSkills, { replace })
  const { file, profiles } = await profileCommand('list')

  const next = []
  if (!node.ok) next.push(`Install Node.js ${required} and run allo setup again.`)
  if (!cli.onPath) next.push(`Run npm link in ${root} so the allo command is on PATH.`)
  else if (!cli.current) next.push(`${cli.path} runs another Allo installation. Run npm link in ${root} to use this one.`)
  if (skills.conflicts) {
    next.push('Some skill directories already hold a different entry. Run allo setup --replace to back them up and link this version.')
  }
  const missing = profiles.filter(profile => !profile.exists)
  if (missing.length) next.push(`Registered profiles point to missing files: ${missing.map(profile => profile.name).join(', ')}.`)

  return {
    version: manifest.version,
    root,
    node,
    cli,
    harnesses: skills.harnesses,
    skills: skills.skills.map(({ name, source, links }) => ({ name, source, links })),
    ...(skills.backups ? { backups: skills.backups } : {}),
    profiles: { file, names: profiles.map(profile => profile.name) },
    ready: next.length === 0,
    next,
  }
}
