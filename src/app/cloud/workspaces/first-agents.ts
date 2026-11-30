import * as v from 'valibot'
import { ref, shallowRef } from 'vue'

import { randomHex } from '@open-pencil/std/random'
import { agentDefSchema, type AgentDef } from '@open-pencil/threads/protocol'

import { templateAgents } from '@/app/threads/live/templates'
import { seedWorkspaceAgents } from '@/app/threads/live/workspace-agents'

import { cloudConnection } from '../sessions/connection'
import { cloudWorkspaceAgents } from './agents'

/*
 * A new workspace's first agents (fork, issue #5): chosen from those of the server's other
 * workspaces, tagged by where they come from, and the bundled ones. Chosen ones are copied: the
 * new workspace's are its own from then on. Choosing none gives it the bundled.
 */

/** One agent to choose from, and where it comes from. */
export interface AgentChoice {
  key: string
  agent: AgentDef
  /** The workspace it is in, or null for a bundled one. */
  from: string | null
}

/** What the New workspace dialog offers, once read. */
export const agentChoices = shallowRef<AgentChoice[]>([])
/** The chosen ones' keys. */
export const chosenAgents = ref<string[]>([])

function readAgents(values: unknown[]): AgentDef[] {
  return values.flatMap((value) => {
    const parsed = v.safeParse(agentDefSchema, value)
    return parsed.success ? [parsed.output] : []
  })
}

/** Reads what the server's workspaces offer, for the dialog that names a new one there. */
export async function readAgentChoices(serverId: string): Promise<void> {
  chosenAgents.value = []
  const bundled = templateAgents().map((agent) => ({
    key: `bundled/${agent.id}`,
    agent,
    from: null
  }))
  agentChoices.value = bundled
  const workspaces = cloudConnection(serverId).workspaces
  const read = await Promise.all(
    workspaces.map(async (workspace) => {
      const state = await cloudWorkspaceAgents
        .forWorkspace({ serverId, workspaceId: workspace.id })
        .catch(() => null)
      return readAgents(state?.agents ?? []).map((agent) => ({
        key: `${workspace.id}/${agent.id}`,
        agent,
        from: workspace.name
      }))
    })
  )
  agentChoices.value = [...read.flat(), ...bundled]
}

/**
 * Gives the workspace just made the chosen agents, each under an ID of its own, or the bundled
 * when none were chosen; the first designer, else the first, starts its threads.
 */
export async function giveFirstAgents(serverId: string, workspaceId: string): Promise<void> {
  const chosen = new Set(chosenAgents.value)
  const picked = agentChoices.value.filter((choice) => chosen.has(choice.key))
  const names = new Set<string>()
  const agents = (picked.length > 0 ? picked.map((choice) => choice.agent) : templateAgents())
    .filter((agent) => !names.has(agent.name) && names.add(agent.name))
    .map((agent) => ({ ...agent, id: `a_${randomHex(4)}` }))
  const designer = agents.find((agent) => agent.name === 'designer') ?? agents.at(0)
  await seedWorkspaceAgents({ serverId, workspaceId }, agents, designer?.id ?? null)
}
