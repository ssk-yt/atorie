import { describe, expect, test } from 'bun:test'

import * as Y from 'yjs'

import type { AgentDef } from '@open-pencil/threads/protocol'

import {
  tellThreadsAboutCloud,
  type ThreadsDocumentStore,
  type WorkspaceAgentsState,
  type WorkspaceRef
} from '@/app/threads/live/access'
import { threadsRoom } from '@/app/threads/live/room'
import { settleAgents } from '@/app/threads/live/roster'
import { templateAgents } from '@/app/threads/live/templates'
import { roomWorkspace, shareWorkspaceAgents } from '@/app/threads/live/workspace-agents'

const REF: WorkspaceRef = { serverId: 'server', workspaceId: 'workspace' }
const designer = templateAgents().find((agent) => agent.name === 'designer') as AgentDef
const shared: AgentDef = { ...designer, id: 'a_0000000a', instructions: 'The workspace’s.' }

async function room() {
  const opened = threadsRoom(
    `d_${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`,
    new Y.Doc(),
    Promise.resolve()
  )
  await opened.ready
  return opened
}

/** A Cloud whose workspace starts as `state`, recording what was seeded. */
function cloudWith(state: Omit<WorkspaceAgentsState, 'ref'>) {
  const seeded: AgentDef[][] = []
  let current: WorkspaceAgentsState = { ref: REF, ...state }
  tellThreadsAboutCloud({
    isCloudBinding: () => true,
    viewsCloudDocument: () => false,
    viewerReadsThreads: () => false,
    joinThreadsRoom: async () => null,
    inbox: () => null,
    saveVersion: async () => undefined,
    agents: {
      forDocument: async () => current,
      forWorkspace: async () => current,
      async seed(ref, agents, defaultAgent) {
        seeded.push(agents)
        current = { ref, agents, defaultAgent, seeded: true, canEdit: true }
        return current
      },
      put: async () => current,
      remove: async () => current,
      setDefault: async () => current
    }
  })
  return seeded
}

const store = {} as ThreadsDocumentStore

describe('a document’s agents kept by its workspace (issue #5)', () => {
  test('take the place of its own, and its threads find theirs by name', async () => {
    const opened = await room()
    settleAgents(opened)
    const own = opened.agents().find((agent) => agent.name === 'designer')
    cloudWith({ agents: [shared], defaultAgent: shared.id, seeded: true, canEdit: false })

    expect(await shareWorkspaceAgents(store, opened)).toBe(true)
    expect(opened.agents()).toEqual([shared])
    // A thread from before names the document's own designer.
    expect(opened.agent(own?.id ?? '')?.id).toBe(shared.id)
    expect(opened.config().defaultAgent).toBe(shared.id)
    expect(opened.ownAgents().length).toBe(9)
    expect(roomWorkspace(opened)?.canEdit).toBe(false)
  })

  test('a workspace never given any gets the document’s own first', async () => {
    const opened = await room()
    settleAgents(opened)
    const seeded = cloudWith({ agents: [], defaultAgent: null, seeded: false, canEdit: true })

    await shareWorkspaceAgents(store, opened)
    expect(seeded).toHaveLength(1)
    expect(seeded[0]?.map((agent) => agent.name).toSorted()).toEqual(
      opened
        .ownAgents()
        .map((agent) => agent.name)
        .toSorted()
    )
    expect(opened.sharesAgents()).toBe(true)
  })

  test('until someone who may change them gives the first, a viewer keeps the document’s', async () => {
    const opened = await room()
    settleAgents(opened)
    const seeded = cloudWith({ agents: [], defaultAgent: null, seeded: false, canEdit: false })

    expect(await shareWorkspaceAgents(store, opened)).toBe(false)
    expect(seeded).toHaveLength(0)
    expect(opened.sharesAgents()).toBe(false)
    expect(opened.agents()).toHaveLength(9)
  })

  test('the document keeps what it adds to each agent, and a blank takes it out', async () => {
    const opened = await room()
    opened.setAgentPrompt('a_0000000a', 'Spacing in 8px steps.')
    expect(opened.agentPrompt('a_0000000a')).toBe('Spacing in 8px steps.')
    expect(opened.agentPrompt('a_0000000b')).toBe('')
    opened.setAgentPrompt('a_0000000a', '  ')
    expect(opened.agentPrompt('a_0000000a')).toBe('')
  })
})
