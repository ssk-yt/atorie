/*
 * The bundled skills' names (04 §3.3). Before the fork's rename (openfigma, now Atorie) the plugin
 * that holds them had the old name, and agent definitions made then still list them under it.
 */

/** The plugin's name, which qualifies its skills (`atorie/review`, `atorie:review` for the CLI). */
export const SKILLS_PLUGIN = 'atorie'

const RENAMED_FROM = 'openfigma/'

/** A skill as an agent definition lists it, under the plugin's name now. */
export function currentSkillId(id: string): string {
  return id.startsWith(RENAMED_FROM) ? `${SKILLS_PLUGIN}/${id.slice(RENAMED_FROM.length)}` : id
}
