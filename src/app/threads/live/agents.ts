import { shallowRef, watch, type WatchStopHandle } from 'vue'

import { randomHex } from '@open-pencil/std/random'
import { currentSkillId, type AgentDef } from '@open-pencil/threads/protocol'

import { useCollabIdentity } from '@/app/collab/identity'
import {
  agentDefs,
  editAgent,
  threadConfig,
  type AgentDef as EditorAgent
} from '@/app/threads/mock/agents'
import { AGENT_ROLES } from '@/app/threads/mock/mentions'
import { AGENTS } from '@/app/threads/mock/store'

import type { WorkspaceRef } from './access'
import type { ThreadsRoom } from './room'
import {
  removeWorkspaceAgent,
  roomWorkspace,
  saveWorkspaceAgent,
  setWorkspaceDefaultAgent,
  workspaceAgents,
  type SharedAgents
} from './workspace-agents'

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
  // A workspace's page shows its agents in the dialog meanwhile (`editWorkspaceAgents`).
  if (workspaceEditing.value) return
  showRoster(room.agents(), room.config())
}

/** Shows `agents` and `config` in the dialog's list, the roster, and the General page. */
function showRoster(
  unsorted: readonly AgentDef[],
  config: Pick<
    ReturnType<ThreadsRoom['config']>,
    'maxHops' | 'defaultAgent' | 'versionBeforeLargeRuns'
  >
) {
  const agents = unsorted.toSorted((a, b) => a.name.localeCompare(b.name))
  const now = JSON.stringify([agents, config])
  if (now === shown) return
  shown = now
  agentDefs.length = 0
  for (const agent of agents) {
    agentDefs.push(forEditor(agent))
    AGENTS[agent.name] = { name: agent.name, color: agent.color }
    AGENT_ROLES[agent.name] = agent.description
  }
  threadConfig.maxHops = config.maxHops
  threadConfig.defaultAgent =
    agents.find((agent) => agent.id === config.defaultAgent)?.name ?? agents.at(0)?.name ?? ''
  threadConfig.versionBeforeLargeRuns = config.versionBeforeLargeRuns
  shownConfig = JSON.stringify(threadConfig)
}

/**
 * Where the Agents dialog writes (issue #5): a workspace's agents, opened from its page or shared
 * by the open document, or the document's own.
 */
export type AgentsTarget = { workspace: WorkspaceRef } | { room: ThreadsRoom }

/** The workspace whose agents the dialog shows from its page, while it does. */
export const workspaceEditing = shallowRef<{ ref: WorkspaceRef; name: string } | null>(null)

/** Where the dialog writes when opened from `room`'s document: its workspace's, if it shares them. */
export function agentsTargetOf(room: ThreadsRoom | null): AgentsTarget | null {
  const editing = workspaceEditing.value
  if (editing) return { workspace: editing.ref }
  if (!room) return null
  const workspace = roomWorkspace(room)
  return workspace ? { workspace: workspace.ref } : { room }
}

/**
 * Saves a definition from the dialog for everyone (04 §1.8): under its ID when it has one, so a
 * rename keeps its threads, or as a new agent. A workspace's goes to every document of it.
 */
export async function saveAgentLive(target: AgentsTarget, def: EditorAgent): Promise<void> {
  const agent = shared(def, def.id ?? `a_${randomHex(4)}`)
  if ('room' in target) target.room.putAgent(agent)
  else await saveWorkspaceAgent(target.workspace, agent)
}

/**
 * Deletes an agent for everyone. Its threads stay, under the name it had (`agentName`), and
 * can no longer run.
 */
export async function deleteAgentLive(target: AgentsTarget, name: string): Promise<void> {
  if ('room' in target) {
    const agent = target.room.agents().find((candidate) => candidate.name === name)
    if (agent) target.room.removeAgent(agent.id)
    return
  }
  const agent = agentDefs.find((candidate) => candidate.name === name)
  if (agent?.id) await removeWorkspaceAgent(target.workspace, agent.id)
}

/** Shows a workspace's agents in the dialog while it is open from the workspace's page. */
function showWorkspace(agents: SharedAgents) {
  showRoster(agents.agents, {
    maxHops: threadConfig.maxHops,
    defaultAgent: agents.defaultAgent ?? '',
    versionBeforeLargeRuns: threadConfig.versionBeforeLargeRuns
  })
}

let stopEditing: WatchStopHandle | null = null

/**
 * Opens a workspace's agents from its page (issue #5): the dialog shows and changes them, and the
 * General page's default agent is the workspace's. Resolves to false where its Cloud keeps none.
 */
export async function editWorkspaceAgents(ref: WorkspaceRef, name: string): Promise<boolean> {
  const agents = await workspaceAgents(ref)
  if (!agents) return false
  stopEditing?.()
  workspaceEditing.value = { ref, name }
  shown = ''
  showWorkspace(agents)
  const defaultName = () => threadConfig.defaultAgent
  stopEditing = watch(defaultName, (now) => {
    if (now === JSON.parse(shownConfig).defaultAgent) return
    const agent = agentDefs.find((candidate) => candidate.name === now)
    if (agent?.id) void setWorkspaceDefaultAgent(ref, agent.id)
  })
  return true
}

/** The workspace's page closed the dialog: the open document's agents show again. */
export function stopEditingWorkspaceAgents(room: ThreadsRoom | null): void {
  stopEditing?.()
  stopEditing = null
  workspaceEditing.value = null
  shown = ''
  if (room) showAgents(room)
}

/** Shows a workspace's agents again in the dialog after they changed, while it is open for them. */
export async function reshowWorkspaceAgents(): Promise<void> {
  const editing = workspaceEditing.value
  if (!editing) return
  const agents = await workspaceAgents(editing.ref)
  if (agents) showWorkspace(agents)
}

/** Writes the General page's rules to the document as they change (05 §11.1). */
export function keepConfig(room: ThreadsRoom): () => void {
  return watch(
    () => JSON.stringify(threadConfig),
    (now) => {
      if (now === shownConfig) return
      const agent = room.agents().find((candidate) => candidate.name === threadConfig.defaultAgent)
      if (!agent) return
      // A workspace's agents start threads with its default, which its documents share.
      const workspace = roomWorkspace(room)
      if (workspace && workspace.defaultAgent !== agent.id)
        void setWorkspaceDefaultAgent(workspace.ref, agent.id)
      room.putConfig({
        maxHops: threadConfig.maxHops,
        defaultAgent: agent.id,
        versionBeforeLargeRuns: threadConfig.versionBeforeLargeRuns
      })
    }
  )
}

/** The agent whose instructions the document adds to, while that dialog shows (issue #5). */
export const agentPromptFor = shallowRef<string | null>(null)

/**
 * Opens an agent from the threads panel: in a document that shares its workspace's agents, what
 * this document adds to the agent's instructions; else the agent's own editor.
 */
export function editAgentHere(room: ThreadsRoom | null, name: string | null): void {
  if (room && name && roomWorkspace(room)) agentPromptFor.value = name
  else editAgent(name)
}
