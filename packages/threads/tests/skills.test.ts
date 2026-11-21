import { describe, expect, test } from 'bun:test'

import { decide } from '#threads/threads/permissions'
import { bundledSkills, cliSkillNames } from '#threads/threads/skills'

describe('bundled skills', () => {
  test('are read from the plugin with what their SKILL.md says', async () => {
    const skills = await bundledSkills()
    expect(skills.map((skill) => skill.id)).toEqual([
      'openfigma/animate',
      'openfigma/comment-triage',
      'openfigma/delegate',
      'openfigma/review'
    ])
    for (const skill of skills) {
      expect(skill.description.length).toBeGreaterThan(20)
      expect(skill.source).toBe('bundled')
    }
  })

  test('an agent gets the ones it lists that exist, as the CLI names them', async () => {
    const skills = await bundledSkills()
    expect(cliSkillNames(['openfigma/review', 'openfigma/missing'], skills)).toEqual([
      'openfigma:review'
    ])
  })

  test('reading a skill needs no permission', () => {
    const context = {
      mode: 'ask' as const,
      cwd: '/tmp/x',
      readOnly: null,
      remembered: new Set<string>()
    }
    expect(decide('Skill', { skill: 'openfigma:review' }, context).behavior).toBe('allow')
  })
})
