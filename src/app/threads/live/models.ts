import * as v from 'valibot'
import { reactive, watch } from 'vue'

import { modelOptionSchema, type CLIName, type ModelOption } from '@open-pencil/threads/protocol'

import type { CompanionClient } from '@/app/threads/companion/client'
import { companionClient, readyCLIs } from '@/app/threads/companion/runtime'

/** The models each of this machine's CLIs offers (03 §2.4 `models.list`); empty until it says. */
const models = reactive<Record<CLIName, ModelOption[]>>({ claude: [], codex: [], agy: [] })

/** Claude's model families, strongest first, as the composer's menu orders them. */
const FAMILIES = ['fable', 'opus', 'sonnet', 'haiku']

/** The models a CLI offers; empty until the Companion has said. */
export function liveModels(cli: CLIName): readonly ModelOption[] {
  return models[cli]
}

const named = (id: string) => (model: ModelOption) => model.id === id || model.aliases.includes(id)

/** The model an ID or alias names, among those its CLI offers. */
export function liveModel(cli: CLIName, id: string): ModelOption | undefined {
  return models[cli].find(named(id))
}

/** A model's line, whatever its version: `claude-opus`, `gpt-astra`. */
const lineOf = (model: ModelOption) => model.id.replaceAll(/-?\d+(?:[.-]\d+)*/g, '')

/**
 * A CLI's models as the menu shows them (05 §5.5): the newest of each line, and the older ones
 * apart. The CLI lists the newest of a line first, so a model it has just begun to offer is there
 * with no word of it here.
 */
export function menuModels(cli: CLIName): { newest: ModelOption[]; older: ModelOption[] } {
  // Claude's strongest first; a model of no known family after them. The others keep their order.
  const rank = (model: ModelOption) => {
    const index = FAMILIES.findIndex((name) => model.id.includes(name))
    return index === -1 ? FAMILIES.length : index
  }
  const seen = new Set<string>()
  const newest: ModelOption[] = []
  const older: ModelOption[] = []
  for (const model of models[cli]) {
    const line = lineOf(model)
    if (seen.has(line)) older.push(model)
    else newest.push(model)
    seen.add(line)
  }
  return { newest: cli === 'claude' ? newest.toSorted((a, b) => rank(a) - rank(b)) : newest, older }
}

/** A model's name in the menu, by its ID or an alias. */
export function modelLabel(id: string): string {
  return Object.values(models).flat().find(named(id))?.label ?? id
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

async function loadModels(client: CompanionClient, cli: CLIName, fresh: boolean) {
  try {
    const answer = v.safeParse(
      v.object({ models: v.array(modelOptionSchema) }),
      await client.request('models.list', { cli, fresh })
    )
    // A CLI that could not say keeps what it said before.
    if (answer.success && answer.output.models.length > 0) models[cli] = answer.output.models
  } catch (error) {
    // No list: the composer shows the thread's model by its ID and offers no others.
    console.warn(`[threads] could not list the models of ${cli}`, error)
  }
}

/**
 * Asks again which models there are, as the menu opens: the Companion asks a CLI the person has
 * updated since, so its new models are there without an update of Atorie.
 */
export async function refreshModels() {
  const client = companionClient()
  if (client) await Promise.all(readyCLIs().map((cli) => loadModels(client, cli, true)))
}

let stopFollowing: (() => void) | null = null

/** Asks which models each CLI offers, and those of one that gets ready later as it does. */
export function followModels(client: CompanionClient) {
  stopFollowing?.()
  const asked = new Set<CLIName>()
  stopFollowing = watch(
    () => readyCLIs(),
    (ready) => {
      for (const cli of ready) {
        if (asked.has(cli)) continue
        asked.add(cli)
        void loadModels(client, cli, false)
      }
    },
    { immediate: true }
  )
}
