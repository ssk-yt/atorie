import { describe, expect, test } from 'bun:test'

import { decide } from '#threads/threads/permissions'
import { bundledSkills, cliSkillNames } from '#threads/threads/skills'

describe('bundled skills', () => {
  test('are read from the plugin with what their SKILL.md says', async () => {
    const skills = await bundledSkills()
    expect(skills.map((skill) => skill.id)).toEqual([
      'atorie/animate',
      'atorie/comment-triage',
      'atorie/create-logo',
      'atorie/delegate',
      'atorie/geometric-logo',
      'atorie/islands',
      'atorie/review',
      'atorie/silhouette-logo'
    ])
    for (const skill of skills) {
      expect(skill.description.length).toBeGreaterThan(20)
      expect(skill.source).toBe('bundled')
    }
  })

  test('an agent gets the ones it lists that exist, as the CLI names them', async () => {
    const skills = await bundledSkills()
    expect(cliSkillNames(['atorie/review', 'atorie/missing'], skills)).toEqual(['atorie:review'])
  })

  test('an agent made before the rename still gets its skills under the new name', async () => {
    const skills = await bundledSkills()
    expect(cliSkillNames(['openfigma/review', 'openfigma/animate'], skills)).toEqual([
      'atorie:review',
      'atorie:animate'
    ])
  })

  test('reading a skill needs no permission', () => {
    const context = {
      mode: 'ask' as const,
      cwd: '/tmp/x',
      readOnly: null,
      remembered: new Set<string>()
    }
    expect(decide('Skill', { skill: 'atorie:review' }, context).behavior).toBe('allow')
  })
})
