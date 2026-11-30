import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { PLUGIN_FILES } from '#threads/plugin/files'
import { currentSkillId, SKILLS_PLUGIN } from '#threads/protocol/skills'

/** The skills Atorie ships to its agents, as a Claude Code plugin (04 §3.3). */
export const BUNDLED_PLUGIN = fileURLToPath(new URL('../plugin', import.meta.url))

/** Where the plugin is: beside the source, or where `preparePlugin` wrote it out. */
let pluginRoot = BUNDLED_PLUGIN

export function pluginPath(): string {
  return pluginRoot
}

/**
 * Makes sure Claude Code has a plugin folder to read. A Companion run from the repository has
 * one beside its source; one compiled into a single executable has only the files inside it, so
 * it writes them under `dataRoot` and uses that copy, written afresh on every start.
 */
export async function preparePlugin(dataRoot: string): Promise<string> {
  const beside = await stat(join(BUNDLED_PLUGIN, 'skills')).catch(() => null)
  if (beside?.isDirectory()) return pluginRoot
  const root = join(dataRoot, 'plugin')
  for (const [path, text] of Object.entries(PLUGIN_FILES)) {
    const file = join(root, path)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, text)
  }
  pluginRoot = root
  return root
}
/** The plugin's name, which qualifies its skills for the CLI (`atorie:review`). */
const PLUGIN_NAME = SKILLS_PLUGIN

export interface SkillInfo {
  /** As an agent definition lists it (`atorie/review`). */
  id: string
  name: string
  description: string
  source: 'bundled' | 'document'
}

/** A frontmatter field of a SKILL.md, on one line. */
function field(text: string, name: string): string | undefined {
  const head = /^---\n([\s\S]*?)\n---/.exec(text)?.[1] ?? ''
  return new RegExp(`^${name}:\\s*(.+)$`, 'm').exec(head)?.[1]?.trim()
}

/** The bundled skills, read from the plugin (03 §2.4 `skills.list`). */
export async function bundledSkills(root = pluginPath()): Promise<SkillInfo[]> {
  const folder = join(root, 'skills')
  const names = await readdir(folder).catch(() => [])
  const skills: SkillInfo[] = []
  for (const name of names.toSorted((a, b) => a.localeCompare(b))) {
    const text = await readFile(join(folder, name, 'SKILL.md'), 'utf8').catch(() => null)
    if (text === null) continue
    skills.push({
      id: `${PLUGIN_NAME}/${name}`,
      name: field(text, 'name') ?? name,
      description: field(text, 'description') ?? '',
      source: 'bundled'
    })
  }
  return skills
}

/**
 * The skills an agent definition turns on, as the CLI names them: only bundled ones, since a
 * document's own skills are not read yet.
 */
export function cliSkillNames(ids: readonly string[], bundled: readonly SkillInfo[]): string[] {
  const known = new Set(bundled.map((skill) => skill.id))
  return ids
    .map(currentSkillId)
    .filter((id) => known.has(id))
    .map((id) => id.replace('/', ':'))
}
