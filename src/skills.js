import { lstat, mkdir, mkdtemp, readdir, readFile, realpath, rename, symlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { AlloError } from './profile.js'

// Harnesses that read skills from a user directory. `.agents/skills` is the shared
// location; the others link to the same source so each harness sees the skill.
export const skillRoots = [
  '.agents/skills',
  '.claude/skills',
  '.codex/skills',
  '.copilot/skills',
  '.gemini/config/skills',
  '.gemini/antigravity-cli/skills',
]

const linkType = process.platform === 'win32' ? 'junction' : 'dir'

async function orMissing(read, path) {
  try {
    return await read(path)
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
}

async function sameTarget(path, target) {
  const resolved = await orMissing(realpath, path)
  return resolved !== undefined && relative(await realpath(target), resolved) === ''
}

export async function findSkills(dir) {
  const source = resolve(dir)
  const entries = await orMissing(path => readdir(path, { withFileTypes: true }), source)
  if (!entries) throw new AlloError('skills_not_found', `Skill directory not found: ${source}`)
  const skills = []
  for (const entry of entries) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue
    if (await orMissing(lstat, join(source, entry.name, 'SKILL.md'))) {
      skills.push({ name: entry.name, source: join(source, entry.name) })
    }
  }
  if (!skills.length) throw new AlloError('skills_not_found', `No <name>/SKILL.md entries in ${source}`)
  return skills.sort((a, b) => a.name.localeCompare(b.name))
}

async function syncAntigravityManifest(home, sourceDir) {
  const file = join(home, '.gemini', 'config', 'skills.json')
  let data = {}
  const existing = await orMissing(path => readFile(path, 'utf8'), file)
  if (existing) {
    try {
      data = JSON.parse(existing)
    } catch {
      data = {}
    }
  }
  const entries = Array.isArray(data.entries) ? [...data.entries] : []
  const normalize = path => String(path ?? '').replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase()
  const wanted = ['~/.agents/skills', (await realpath(sourceDir)).replaceAll('\\', '/')]
  let changed = false
  for (const path of wanted) {
    if (!entries.some(entry => typeof entry?.path === 'string' && normalize(entry.path) === normalize(path))) {
      entries.push({ path })
      changed = true
    }
  }
  if (!changed) return
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, JSON.stringify({ ...data, entries }, null, 2) + '\n', 'utf8')
}

/**
 * Link every `<dir>/<name>/SKILL.md` into the harness skill directories.
 * Links that already resolve to the source are left alone. Other existing entries
 * are reported as conflicts unless `replace` is set, which moves them to
 * `~/.agents/skill-backups/` first.
 */
export async function installSkills(dir, { replace = false, home = homedir() } = {}) {
  const skills = await findSkills(dir)
  let backupRoot
  const results = []
  for (const skill of skills) {
    const links = []
    for (const root of skillRoots) {
      const path = join(home, root, skill.name)
      if (await sameTarget(path, skill.source)) {
        links.push({ path, status: 'unchanged' })
        continue
      }
      const current = await orMissing(lstat, path)
      let backup
      if (current) {
        if (!replace) {
          links.push({ path, status: 'conflict', current: await orMissing(realpath, path) ?? path })
          continue
        }
        if (!backupRoot) {
          const parent = join(home, '.agents', 'skill-backups')
          await mkdir(parent, { recursive: true })
          backupRoot = await mkdtemp(join(parent, 'allo-'))
        }
        backup = join(backupRoot, relative(home, path))
        await mkdir(dirname(backup), { recursive: true })
        await rename(path, backup)
      }
      try {
        await mkdir(dirname(path), { recursive: true })
        await symlink(skill.source, path, linkType)
      } catch (error) {
        if (backup) await rename(backup, path)
        throw error
      }
      links.push(backup ? { path, status: 'replaced', backup } : { path, status: 'installed' })
    }
    results.push({ ...skill, links })
  }
  await syncAntigravityManifest(home, dir)
  const conflicts = results.flatMap(skill => skill.links.filter(link => link.status === 'conflict'))
  return { skills: results, conflicts: conflicts.length, ...(backupRoot ? { backups: backupRoot } : {}) }
}
