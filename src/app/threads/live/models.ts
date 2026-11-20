import * as v from 'valibot'
import { reactive } from 'vue'

import { modelOptionSchema, type ModelOption } from '@open-pencil/threads/protocol'

import type { CompanionClient } from '@/app/threads/companion/client'

/** The models this machine's Claude Code offers (03 §2.4 `models.list`); empty until it says. */
const models = reactive<ModelOption[]>([])

/** Claude's model families, strongest first, as the composer's menu orders them. */
const FAMILIES = ['fable', 'opus', 'sonnet', 'haiku']

/** The models the CLI offers; empty until the Companion has said. */
export function liveModels(): readonly ModelOption[] {
  return models
}

/**
 * The models the composer's menu offers (05 §5.5): the newest of each family, strongest first,
 * and the chosen one if it is an older model. The CLI lists the newest of a family first.
 */
export function menuModels(chosen: string): ModelOption[] {
  // A model of no known family is a family of its own, after the known ones.
  const rank = (model: ModelOption) => {
    const index = FAMILIES.findIndex((name) => model.id.includes(name))
    return index === -1 ? FAMILIES.length : index
  }
  const newest = new Map<string, ModelOption>()
  for (const model of models) {
    const family = FAMILIES.find((name) => model.id.includes(name)) ?? model.id
    if (!newest.has(family)) newest.set(family, model)
  }
  const menu = [...newest.values()].toSorted((a, b) => rank(a) - rank(b))
  const current = models.find((model) => model.id === chosen || model.aliases.includes(chosen))
  if (current && !menu.includes(current)) menu.push(current)
  return menu
}

/** A model's name in the menu, by its ID or an alias. */
export function modelLabel(id: string): string {
  return models.find((model) => model.id === id || model.aliases.includes(id))?.label ?? id
}

/** A skill an agent can be given, as the Companion lists it (03 §2.4 `skills.list`). */
export interface LiveSkill {
  id: string
  name: string
  description: string
}

const skillSchema = v.object({ id: v.string(), name: v.string(), description: v.string() })
const skills = reactive<LiveSkill[]>([])

/** The skills the Agents dialog offers; empty until the Companion has said. */
export function liveSkills(): readonly LiveSkill[] {
  return skills
}

/** Asks the Companion once which skills it can give an agent, for the Agents dialog. */
export async function loadSkills(client: CompanionClient) {
  try {
    const answer = v.safeParse(
      v.object({ skills: v.array(skillSchema) }),
      await client.request('skills.list', {})
    )
    if (!answer.success) return
    skills.length = 0
    for (const skill of answer.output.skills) skills.push(skill)
  } catch (error) {
    console.warn('[threads] could not list the skills', error)
  }
}

/** Asks the Companion once which models its Claude Code offers, for the composer's menu. */
export async function loadModels(client: CompanionClient) {
  try {
    const answer = v.safeParse(
      v.object({ models: v.array(modelOptionSchema) }),
      await client.request('models.list', { cli: 'claude' })
    )
    if (!answer.success) return
    models.length = 0
    for (const model of answer.output.models) models.push(model)
  } catch (error) {
    // No list: the composer shows the thread's model by its ID and offers no others.
    console.warn('[threads] could not list the models', error)
  }
}
