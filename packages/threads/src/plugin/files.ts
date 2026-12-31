/**
 * The plugin's files, carried inside the Companion so that a Companion compiled into one
 * executable can still hand Claude Code a plugin folder (`preparePlugin`, `threads/skills.ts`).
 * Bun inlines each file's text when it bundles; in the repository they are read as they are.
 */
import animate from './skills/animate/SKILL.md' with { type: 'text' }
import commentTriage from './skills/comment-triage/SKILL.md' with { type: 'text' }
import createLogo from './skills/create-logo/SKILL.md' with { type: 'text' }
import delegate from './skills/delegate/SKILL.md' with { type: 'text' }
import geometricLogo from './skills/geometric-logo/SKILL.md' with { type: 'text' }
import islands from './skills/islands/SKILL.md' with { type: 'text' }
import review from './skills/review/SKILL.md' with { type: 'text' }
import silhouetteLogo from './skills/silhouette-logo/SKILL.md' with { type: 'text' }

/** The manifest, as `.claude-plugin/plugin.json` has it. */
const MANIFEST = {
  name: 'atorie',
  version: '0.0.0',
  description: 'Skills Atorie gives the agents of its threads'
}

/** Each file of the plugin by its path inside the plugin folder. */
export const PLUGIN_FILES: Readonly<Record<string, string>> = {
  '.claude-plugin/plugin.json': `${JSON.stringify(MANIFEST, null, 2)}\n`,
  'skills/animate/SKILL.md': animate,
  'skills/comment-triage/SKILL.md': commentTriage,
  'skills/create-logo/SKILL.md': createLogo,
  'skills/delegate/SKILL.md': delegate,
  'skills/geometric-logo/SKILL.md': geometricLogo,
  'skills/islands/SKILL.md': islands,
  'skills/review/SKILL.md': review,
  'skills/silhouette-logo/SKILL.md': silhouetteLogo
}
