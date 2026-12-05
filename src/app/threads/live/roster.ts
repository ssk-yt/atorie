import { SECOND_MS, sleep } from '@open-pencil/std/timing'
import { currentSkillId, type AgentDef } from '@open-pencil/threads/protocol'

import { offerMissingAgents } from './missing-agents'
import type { ThreadsRoom } from './room'
import { templateAgentId, templateAgents } from './templates'

/*
 * The agents a document has (04 §1.8), settled once its own threads are in: those of a Cloud
 * document once its room is in step, a file's once its copy came in. A machine that opens a
 * document for the first time sees its agents before giving it any; given earlier, the bundled
 * ones would come back over a removal, or over an edit, as the room syncs.
 */

/**
 * Gives `room` the bundled agents it never had, by name and by ID, so none a person removed or
 * changed is touched; then merges agents that share a name into one.
 */
export function settleAgents(room: ThreadsRoom): void {
  // A workspace's agents are its own to give (`workspace-agents.ts`): the document's stay as kept,
  // and someone who may add to them is asked about those its threads ran as that it lacks.
  if (room.sharesAgents()) {
    waiting(room).done()
    offerMissingAgents(room)
    return
  }
  room.doc.transact(() => {
    giveTemplates(room)
    mergeTwins(room)
    renameSkills(room)
  })
  waiting(room).done()
}

/** How long starting a thread waits for the agents to settle before it goes on without. */
const SETTLE_WAIT_MS = 10 * SECOND_MS

const settled = new WeakMap<ThreadsRoom, { promise: Promise<void>; done: () => void }>()

function waiting(room: ThreadsRoom) {
  let entry = settled.get(room)
  if (!entry) {
    let done: () => void = () => undefined
    const promise = new Promise<void>((resolve) => {
      done = resolve
    })
    entry = { promise, done }
    settled.set(room, entry)
  }
  return entry
}

/**
 * Resolves once `room`'s agents have settled here, or after a while without: a document's first
 * thread looks for its agent among them, which a Cloud document has only once in step.
 */
export function agentsSettled(room: ThreadsRoom): Promise<void> {
  return Promise.race([waiting(room).promise, sleep(SETTLE_WAIT_MS)])
}

/**
 * Definitions made before the fork's rename list the bundled skills under the old name; they take
 * the new one, and keep when they were last changed, which only a person's edit moves.
 */
function renameSkills(room: ThreadsRoom) {
  for (const agent of room.agents()) {
    const skills = agent.skills.map(currentSkillId)
    if (skills.some((skill, index) => skill !== agent.skills[index]))
      room.putAgent({ ...agent, skills })
  }
}

/** The mark a document given the bundled agents carries; one given them once never gets more. */
const TEMPLATES_GIVEN = 1

function giveTemplates(room: ThreadsRoom) {
  if (room.templatesGiven() >= TEMPLATES_GIVEN) return
  const agents = room.agents()
  const names = new Set(agents.map((agent) => agent.name))
  const ids = new Set(agents.map((agent) => agent.id))
  for (const agent of templateAgents())
    if (!names.has(agent.name) && !ids.has(agent.id)) room.putAgent(agent)
  room.markTemplatesGiven(TEMPLATES_GIVEN)
}

/**
 * The one of several same-named agents that stays: one a thread uses before one none does, then
 * the last changed, then the bundled one, then the lowest ID. Every machine picks the same one.
 */
function survivor(name: string, twins: AgentDef[], used: Set<string>): AgentDef {
  const bundled = templateAgentId(name)
  const rank = (agent: AgentDef) => [used.has(agent.id) ? 0 : 1, agent.updatedAt] as const
  return twins.reduce((best, agent) => {
    const [a, b] = [rank(agent), rank(best)]
    if (a[0] !== b[0]) return a[0] < b[0] ? agent : best
    if (a[1] !== b[1]) return a[1] > b[1] ? agent : best
    if ((agent.id === bundled) !== (best.id === bundled)) return agent.id === bundled ? agent : best
    return agent.id < best.id ? agent : best
  })
}

/**
 * Agents sharing a name, as machines that each gave a document the bundled agents under IDs of
 * their own left it (before those IDs came from the names), become one: the threads of the others
 * go to the one that stays, and so does the default agent.
 */
export function mergeTwins(room: ThreadsRoom): void {
  const byName = new Map<string, AgentDef[]>()
  for (const agent of room.agents())
    byName.set(agent.name, [...(byName.get(agent.name) ?? []), agent])
  const threads = room.threads()
  const used = new Set(threads.map((thread) => thread.agent))
  for (const [name, twins] of byName) {
    if (twins.length < 2) continue
    const kept = survivor(name, twins, used)
    const gone = new Set(twins.flatMap((agent) => (agent.id === kept.id ? [] : [agent.id])))
    for (const thread of threads)
      if (gone.has(thread.agent)) room.putThread({ ...thread, agent: kept.id })
    const config = room.config()
    if (gone.has(config.defaultAgent)) room.putConfig({ ...config, defaultAgent: kept.id })
    for (const id of gone) room.removeAgent(id)
  }
}
