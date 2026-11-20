import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** The skills OpenFigma ships to its agents, as a Claude Code plugin (04 §3.3). */
export const BUNDLED_PLUGIN = fileURLToPath(new URL('../plugin', import.meta.url))
/** The plugin's name, which qualifies its skills for the CLI (`openfigma:review`). */
const PLUGIN_NAME = 'openfigma'

export interface SkillInfo {
  /** As an agent definition lists it (`openfigma/review`). */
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
export async function bundledSkills(root = BUNDLED_PLUGIN): Promise<SkillInfo[]> {
  const folder = join(root, 'skills')
  const names = await readdir(folder).catch(() => [])
  const skills: SkillInfo[] = []
  for (const name of names.toSorted()) {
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
  return ids.filter((id) => known.has(id)).map((id) => id.replace('/', ':'))
}
