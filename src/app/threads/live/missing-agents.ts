import { shallowRef } from 'vue'

import { randomHex } from '@open-pencil/std/random'
import type { AgentDef } from '@open-pencil/threads/protocol'

import type { WorkspaceRef } from './access'
import type { ThreadsRoom } from './room'
import { roomWorkspace, saveWorkspaceAgent } from './workspace-agents'

/*
 * Agents a document's threads ran as that the workspace it is in now lacks (issue #5): a file put
 * on Cloud, or a document from another workspace. The document still keeps their definitions, so
 * someone who may change the workspace's agents is asked, once, whether to add them; those left
 * out are never asked about again, and their threads keep their names and cannot run.
 */

export interface MissingAgentsOffer {
  room: ThreadsRoom
  ref: WorkspaceRef
  agents: AgentDef[]
}

/** The offer the dialog shows, if any (`MissingAgentsDialog.vue`). */
export const missingAgentsOffer = shallowRef<MissingAgentsOffer | null>(null)

/**
 * The agents `room`'s threads ran as that its agents no longer include, as the document's own copy
 * defines them, one for each name, leaving out those someone chose not to add.
 */
export function missingAgents(room: ThreadsRoom): AgentDef[] {
  const declined = new Set(room.declinedAgents())
  const own = new Map(room.ownAgents().map((agent) => [agent.id, agent]))
  const missing = new Map<string, AgentDef>()
  for (const thread of room.threads()) {
    if (room.agent(thread.agent)) continue
    const agent = own.get(thread.agent)
    if (agent && !declined.has(agent.name)) missing.set(agent.name, agent)
  }
  return [...missing.values()]
}

/** Offers the agents `room` lacks, if its workspace's agents are ones this person may change. */
function offer(room: ThreadsRoom): boolean {
  const workspace = roomWorkspace(room)
  if (!workspace?.canEdit || missingAgentsOffer.value) return false
  const agents = missingAgents(room)
  if (agents.length === 0) return false
  missingAgentsOffer.value = { room, ref: workspace.ref, agents }
  return true
}

/** The rooms already looking for agents they lack, so settling again adds no second look. */
const looking = new WeakSet<ThreadsRoom>()

/**
 * Offers the agents `room` lacks once its threads are in, which a Cloud document has only as its
 * room comes into step; at most once while it is open. Called as its workspace's agents settle.
 */
export function offerMissingAgents(room: ThreadsRoom): void {
  if (looking.has(room)) return
  looking.add(room)
  if (offer(room)) return
  const stop = room.observe(() => {
    if (offer(room)) stop()
  })
}

/**
 * Adds `chosen` to the workspace, each under its own ID unless the workspace has that ID already,
 * and records the rest as declined. The threads follow by name either way (`room.agent`).
 */
export async function answerMissingAgents(
  answer: MissingAgentsOffer,
  chosen: AgentDef[]
): Promise<void> {
  const taken = new Set(roomWorkspace(answer.room)?.agents.map((agent) => agent.id))
  for (const agent of chosen) {
    const id = taken.has(agent.id) ? `a_${randomHex(4)}` : agent.id
    await saveWorkspaceAgent(answer.ref, { ...agent, id })
  }
  const added = new Set(chosen.map((agent) => agent.name))
  answer.room.declineAgents(
    answer.agents.filter((agent) => !added.has(agent.name)).map((agent) => agent.name)
  )
}
