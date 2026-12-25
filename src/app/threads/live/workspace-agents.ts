import { isClient, useEventListener } from '@vueuse/core'
import * as v from 'valibot'
import { reactive } from 'vue'

import { agentDefSchema, type AgentDef } from '@open-pencil/threads/protocol'

import {
  workspaceAgentsCloud,
  type ThreadsDocumentStore,
  type WorkspaceAgentsState,
  type WorkspaceRef
} from './access'
import type { ThreadsRoom } from './room'
import { templateAgents } from './templates'

/*
 * The agents of a document's workspace (issue #5), which take the place of the document's own
 * where its Cloud keeps them: one definition each, which every document of the workspace shares,
 * and the agent its new threads start with. A workspace never given any gets its first from the
 * document that opens first, its own agents, so what a document grew stays, else the bundled.
 */

/** A workspace's agents as threads read them. */
export interface SharedAgents {
  ref: WorkspaceRef
  agents: AgentDef[]
  defaultAgent: string | null
  canEdit: boolean
}

const keyOf = (ref: WorkspaceRef) => `${ref.serverId}/${ref.workspaceId}`

/** Each workspace's agents, as last read. */
const shared = reactive(new Map<string, SharedAgents>())
/** The rooms showing each workspace's agents, which hear when they change. */
const users = new Map<string, Set<ThreadsRoom>>()
/** The workspace whose agents each room shows. */
const workspaceOf = new WeakMap<ThreadsRoom, WorkspaceRef>()

function tellRooms(key: string) {
  for (const room of users.get(key) ?? []) room.useAgents(sourceOf(key))
}

function sourceOf(key: string) {
  return {
    agents: () => shared.get(key)?.agents ?? [],
    defaultAgent: () => shared.get(key)?.defaultAgent ?? null
  }
}

/** The agents Cloud gave, without those this version cannot read. */
export function readableAgents(state: WorkspaceAgentsState): AgentDef[] {
  return state.agents.flatMap((value) => {
    const parsed = v.safeParse(agentDefSchema, value)
    return parsed.success ? [parsed.output] : []
  })
}

/** Keeps a workspace's agents as Cloud gave them, telling the rooms that show them. */
function keep(state: WorkspaceAgentsState): SharedAgents {
  const agents = readableAgents(state)
  const kept = {
    ref: state.ref,
    agents,
    defaultAgent: state.defaultAgent,
    canEdit: state.canEdit
  }
  const key = keyOf(state.ref)
  shared.set(key, kept)
  tellRooms(key)
  return kept
}

/** The first agents for a workspace never given any: the room's own, else the bundled. */
function firstAgents(room: ThreadsRoom): { agents: AgentDef[]; defaultAgent: string | null } {
  const own = room.ownAgents()
  const agents = own.length > 0 ? own : templateAgents()
  const named = room.config().defaultAgent
  const defaultAgent =
    agents.find((agent) => agent.id === named)?.id ??
    agents.find((agent) => agent.name === 'designer')?.id ??
    null
  return { agents, defaultAgent }
}

/**
 * Gives `room` the agents of its document's workspace, where its Cloud keeps them, and resolves
 * to whether it did. Elsewhere the room keeps its own: a file, or a Cloud without them.
 */
export async function shareWorkspaceAgents(
  store: ThreadsDocumentStore,
  room: ThreadsRoom
): Promise<boolean> {
  const cloud = workspaceAgentsCloud()
  const state = await cloud.forDocument(store).catch((error: unknown) => {
    console.warn('[threads] could not read the workspace’s agents:', error)
    return null
  })
  // Until someone who may change them gives the workspace its first, the document keeps its own.
  if (!state || (!state.seeded && !state.canEdit)) {
    leave(room)
    room.useAgents(null)
    return false
  }
  if (state.seeded) keep(state)
  else {
    const first = firstAgents(room)
    keep(await cloud.seed(state.ref, first.agents, first.defaultAgent))
  }
  const key = keyOf(state.ref)
  leave(room)
  workspaceOf.set(room, state.ref)
  users.set(key, (users.get(key) ?? new Set()).add(room))
  room.useAgents(sourceOf(key))
  return true
}

/** The room no longer shows its workspace's agents. */
function leave(room: ThreadsRoom) {
  const ref = workspaceOf.get(room)
  if (ref) users.get(keyOf(ref))?.delete(room)
  workspaceOf.delete(room)
}

/** The workspace whose agents `room` shows, if it shows a workspace's. */
export function roomWorkspace(room: ThreadsRoom): SharedAgents | null {
  const ref = workspaceOf.get(room)
  return ref ? (shared.get(keyOf(ref)) ?? null) : null
}

/** A workspace's agents, as last read, for its own page; reads them first if not yet. */
export async function workspaceAgents(ref: WorkspaceRef): Promise<SharedAgents | null> {
  const state = await workspaceAgentsCloud().forWorkspace(ref)
  if (!state) return null
  if (!state.seeded && state.canEdit) {
    const bundled = templateAgents()
    const designer = bundled.find((agent) => agent.name === 'designer')?.id ?? null
    return keep(await workspaceAgentsCloud().seed(ref, bundled, designer))
  }
  return keep(state)
}

/** Reads a workspace's agents again, as another member may have changed them. */
async function refresh(ref: WorkspaceRef): Promise<void> {
  const state = await workspaceAgentsCloud()
    .forWorkspace(ref)
    .catch(() => null)
  if (state) keep(state)
}

/** Saves one of a workspace's agents, new or changed, for every document of it. */
export async function saveWorkspaceAgent(ref: WorkspaceRef, agent: AgentDef): Promise<void> {
  keep(await workspaceAgentsCloud().put(ref, agent))
}

/** Removes one of a workspace's agents; their threads stay, and can no longer run. */
export async function removeWorkspaceAgent(ref: WorkspaceRef, agentId: string): Promise<void> {
  keep(await workspaceAgentsCloud().remove(ref, agentId))
}

/** Sets the agent a workspace's new threads start with. */
export async function setWorkspaceDefaultAgent(
  ref: WorkspaceRef,
  agentId: string | null
): Promise<void> {
  keep(await workspaceAgentsCloud().setDefault(ref, agentId))
}

/** Writes several workspaces' agents into a new one: those chosen when it is made. */
export async function seedWorkspaceAgents(
  ref: WorkspaceRef,
  agents: AgentDef[],
  defaultAgent: string | null
): Promise<void> {
  keep(await workspaceAgentsCloud().seed(ref, agents, defaultAgent))
}

// Another member may have changed them while this page was away.
if (isClient)
  useEventListener(window, 'focus', () => {
    for (const { ref } of shared.values()) void refresh(ref)
  })
