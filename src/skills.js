import { lstat, mkdir, mkdtemp, readdir, readFile, realpath, rename, symlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { AlloError } from './profile.js'

// Harnesses that read skills from a user directory. `.agents/skills` is the shared
// location; the others link to the same source so each harness sees the skill.
// Roots with `when` are linked only if that harness's config directory exists,
// so setup does not create folders for harnesses the person does not use.
// Re-run `allo setup` after installing another harness.
export const skillRoots = [
  { root: '.agents/skills', harness: 'shared (.agents)' },
  { root: '.claude/skills', harness: 'Claude Code' },
  { root: '.codex/skills', harness: 'Codex' },
  { root: '.copilot/skills', harness: 'GitHub Copilot' },
  { root: '.gemini/skills', harness: 'Gemini CLI', when: '.gemini' },
  { root: '.gemini/config/skills', harness: 'Antigravity', when: '.gemini' },
  { root: '.gemini/antigravity-cli/skills', harness: 'Antigravity CLI', when: '.gemini' },
  { root: '.cursor/skills', harness: 'Cursor', when: '.cursor' },
  { root: '.config/opencode/skills', harness: 'OpenCode', when: '.config/opencode' },
  { root: '.factory/skills', harness: 'Factory Droid', when: '.factory' },
  { root: '.pi/agent/skills', harness: 'Pi', when: '.pi' },
  { root: '.kiro/skills', harness: 'Kiro', when: '.kiro' },
  { root: '.codeium/windsurf/skills', harness: 'Windsurf', when: '.codeium/windsurf' },
  { root: '.qwen/skills', harness: 'Qwen Code', when: '.qwen' },
]

async function activeRoots(home) {
  const active = []
  for (const entry of skillRoots) {
    if (!entry.when || await orMissing(lstat, join(home, entry.when))) active.push(entry)
  }
  return active
}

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
  const roots = await activeRoots(home)
  let backupRoot
  const results = []
  for (const skill of skills) {
    const links = []
    for (const { root, harness } of roots) {
      const path = join(home, root, skill.name)
      if (await sameTarget(path, skill.source)) {
        links.push({ harness, path, status: 'unchanged' })
        continue
      }
      const current = await orMissing(lstat, path)
      let backup
      if (current) {
        if (!replace) {
          links.push({ harness, path, status: 'conflict', current: await orMissing(realpath, path) ?? path })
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
      links.push(backup ? { harness, path, status: 'replaced', backup } : { harness, path, status: 'installed' })
    }
    results.push({ ...skill, links })
  }
  if (roots.some(entry => entry.root.startsWith('.gemini/'))) await syncAntigravityManifest(home, dir)
  const conflicts = results.flatMap(skill => skill.links.filter(link => link.status === 'conflict'))
  return {
    harnesses: roots.map(entry => entry.harness),
    skills: results,
    conflicts: conflicts.length,
    ...(backupRoot ? { backups: backupRoot } : {}),
  }
}
