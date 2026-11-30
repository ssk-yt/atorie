import { watch } from 'vue'

import { randomHex } from '@open-pencil/std/random'
import { currentSkillId, type AgentDef } from '@open-pencil/threads/protocol'

import { useCollabIdentity } from '@/app/collab/identity'
import { agentDefs, threadConfig, type AgentDef as EditorAgent } from '@/app/threads/mock/agents'
import { AGENT_ROLES } from '@/app/threads/mock/mentions'
import { AGENTS } from '@/app/threads/mock/store'

import type { ThreadsRoom } from './room'

/*
 * The document's agents and thread rules (04 §1.1, §1.8) as the Agents dialog edits them: the
 * shared definitions shown in its list, and its changes written back for everyone.
 */

type Ability = AgentDef['abilities'][number]

/** The dialog's tool groups and the shared definition's abilities: the same, but for one name. */
const ABILITY_OF: Record<string, Ability> = {
  read: 'read',
  edit: 'edit',
  export: 'export',
  comment: 'comment',
  threads: 'threads',
  code: 'codeLayers',
  eval: 'eval'
}
const GROUP_OF = Object.fromEntries(
  Object.entries(ABILITY_OF).map(([group, ability]) => [ability, group])
)

function forEditor(agent: AgentDef): EditorAgent {
  return {
    id: agent.id,
    name: agent.name,
    description: agent.description,
    color: agent.color,
    runtime: agent.runtime,
    model: agent.model,
    effort: agent.effort,
    mode: agent.mode,
    tools: agent.abilities.flatMap((ability) => GROUP_OF[ability] ?? []),
    // Made before the rename, a definition lists its skills under the old name (`roster.ts`).
    skills: agent.skills.map(currentSkillId),
    maxTurns: agent.maxTurns,
    replyPolicy: agent.replyPolicy,
    orchestrates: agent.orchestrates,
    prompt: agent.instructions
  }
}

function shared(def: EditorAgent, id: string): AgentDef {
  return {
    id,
    name: def.name,
    description: def.description,
    color: def.color,
    runtime: def.runtime,
    model: def.model,
    effort: def.effort,
    mode: def.mode,
    abilities: def.tools.flatMap((group) => ABILITY_OF[group] ?? []),
    skills: def.skills,
    orchestrates: def.orchestrates,
    replyPolicy: def.replyPolicy,
    maxTurns: def.maxTurns,
    instructions: def.prompt,
    updatedBy: useCollabIdentity().name.value,
    updatedAt: new Date().toISOString()
  }
}

/** Rules as the dialog last showed them, so writing them back does not read as a change. */
let shownConfig = ''

/** What the dialog last showed, so a change elsewhere in the threads does not redraw it. */
let shown = ''

/** Brings the dialog's list, the roster and the General page in line with the document's. */
export function showAgents(room: ThreadsRoom) {
  const agents = room.agents().toSorted((a, b) => a.name.localeCompare(b.name))
  const now = JSON.stringify([agents, room.config()])
  if (now === shown) return
  shown = now
  agentDefs.length = 0
  for (const agent of agents) {
    agentDefs.push(forEditor(agent))
    AGENTS[agent.name] = { name: agent.name, color: agent.color }
    AGENT_ROLES[agent.name] = agent.description
  }
  const config = room.config()
  threadConfig.maxHops = config.maxHops
  threadConfig.defaultAgent =
    agents.find((agent) => agent.id === config.defaultAgent)?.name ?? agents.at(0)?.name ?? ''
  threadConfig.versionBeforeLargeRuns = config.versionBeforeLargeRuns
  shownConfig = JSON.stringify(threadConfig)
}

/**
 * Saves a definition from the dialog for everyone (04 §1.8): under its ID when it has one, so a
 * rename keeps its threads, or as a new agent.
 */
export function saveAgentLive(room: ThreadsRoom, def: EditorAgent) {
  room.putAgent(shared(def, def.id ?? `a_${randomHex(4)}`))
}

/**
 * Deletes an agent for everyone. Its threads stay, under the name it had (`agentName`), and
 * can no longer run.
 */
export function deleteAgentLive(room: ThreadsRoom, name: string) {
  const agent = room.agents().find((candidate) => candidate.name === name)
  if (agent) room.removeAgent(agent.id)
}

/** Writes the General page's rules to the document as they change (05 §11.1). */
export function keepConfig(room: ThreadsRoom): () => void {
  return watch(
    () => JSON.stringify(threadConfig),
    (now) => {
      if (now === shownConfig) return
      const agent = room.agents().find((candidate) => candidate.name === threadConfig.defaultAgent)
      if (!agent) return
      room.putConfig({
        maxHops: threadConfig.maxHops,
        defaultAgent: agent.id,
        versionBeforeLargeRuns: threadConfig.versionBeforeLargeRuns
      })
    }
  )
}
