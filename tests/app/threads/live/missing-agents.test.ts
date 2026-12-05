import { afterEach, describe, expect, test } from 'bun:test'

import * as Y from 'yjs'

import type { AgentDef, ThreadRecord } from '@open-pencil/threads/protocol'

import {
  tellThreadsAboutCloud,
  type ThreadsDocumentStore,
  type WorkspaceAgentsState,
  type WorkspaceRef
} from '@/app/threads/live/access'
import {
  answerMissingAgents,
  missingAgents,
  missingAgentsOffer,
  offerMissingAgents
} from '@/app/threads/live/missing-agents'
import { threadsRoom } from '@/app/threads/live/room'
import { settleAgents } from '@/app/threads/live/roster'
import { templateAgents } from '@/app/threads/live/templates'
import { shareWorkspaceAgents } from '@/app/threads/live/workspace-agents'

const designer = templateAgents().find((agent) => agent.name === 'designer') as AgentDef
const critic = templateAgents().find((agent) => agent.name === 'critic') as AgentDef
const ownOnly: AgentDef = { ...designer, id: 'a_000000f1', name: 'brander', color: '#123456' }

const thread = (id: string, agent: AgentDef): ThreadRecord => ({
  id,
  agent: agent.id,
  agentName: agent.name,
  anchors: [],
  title: id,
  state: 'complete',
  origin: { kind: 'user', by: 'me' },
  cli: 'claude',
  settings: {},
  sessions: {},
  createdBy: 'me',
  createdAt: designer.updatedAt,
  updatedAt: designer.updatedAt
})

/** A document from elsewhere: its threads ran as designer, critic, and an agent of its own. */
async function documentFromElsewhere() {
  const opened = threadsRoom(
    `d_${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`,
    new Y.Doc(),
    Promise.resolve()
  )
  await opened.ready
  for (const agent of [designer, critic, ownOnly]) opened.putAgent(agent)
  opened.putThread(thread('t_0000000000000001', designer))
  opened.putThread(thread('t_0000000000000002', critic))
  opened.putThread(thread('t_0000000000000003', ownOnly))
  opened.putThread(thread('t_0000000000000004', ownOnly))
  return opened
}

/**
 * A workspace that has only designer, under an ID of its own; `put` adds to it. Each test's is
 * another, so the rooms earlier tests left open in theirs hear nothing of it.
 */
function workspaceWithDesigner(canEdit = true) {
  const REF: WorkspaceRef = { serverId: 'server', workspaceId: crypto.randomUUID() }
  let current: WorkspaceAgentsState = {
    ref: REF,
    agents: [{ ...designer, id: 'a_0000000d' }],
    defaultAgent: 'a_0000000d',
    seeded: true,
    canEdit
  }
  const put: AgentDef[] = []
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
      seed: async () => current,
      async put(_ref, agent) {
        put.push(agent)
        current = { ...current, agents: [...current.agents, agent] }
        return current
      },
      remove: async () => current,
      setDefault: async () => current
    }
  })
  return put
}

const store = {} as ThreadsDocumentStore

afterEach(() => {
  missingAgentsOffer.value = null
})

describe('agents a document’s threads ran as that its workspace lacks (issue #5)', () => {
  test('are the ones no workspace agent answers to, by ID or by name, one for each name', async () => {
    const opened = await documentFromElsewhere()
    workspaceWithDesigner()
    await shareWorkspaceAgents(store, opened)

    expect(missingAgents(opened).map((agent) => agent.name)).toEqual(['critic', 'brander'])
  })

  test('settling the workspace’s agents asks once', async () => {
    const opened = await documentFromElsewhere()
    workspaceWithDesigner()
    await shareWorkspaceAgents(store, opened)
    settleAgents(opened)
    expect(missingAgentsOffer.value?.agents.map((agent) => agent.name)).toEqual([
      'critic',
      'brander'
    ])
  })

  test('someone who may change the workspace’s agents is asked, and those added run again', async () => {
    const opened = await documentFromElsewhere()
    const put = workspaceWithDesigner()
    await shareWorkspaceAgents(store, opened)
    offerMissingAgents(opened)
    const offer = missingAgentsOffer.value
    if (!offer) throw new Error('nobody was asked')

    await answerMissingAgents(offer, [ownOnly])
    expect(put.map((agent) => [agent.name, agent.id])).toEqual([['brander', ownOnly.id]])
    expect(opened.agent(ownOnly.id)?.name).toBe('brander')
    // The one left out is not asked about again, and its threads keep their name.
    expect(opened.declinedAgents()).toEqual(['critic'])
    expect(missingAgents(opened)).toEqual([])
    expect(opened.agent(critic.id)).toBeNull()
  })

  test('nobody who may not change them is asked', async () => {
    const opened = await documentFromElsewhere()
    workspaceWithDesigner(false)
    await shareWorkspaceAgents(store, opened)
    offerMissingAgents(opened)

    expect(missingAgentsOffer.value).toBeNull()
  })

  test('the question waits for the threads, which a Cloud document gets as its room syncs', async () => {
    const opened = threadsRoom('d_00000000000000f0', new Y.Doc(), Promise.resolve())
    await opened.ready
    workspaceWithDesigner()
    await shareWorkspaceAgents(store, opened)
    offerMissingAgents(opened)
    expect(missingAgentsOffer.value).toBeNull()

    opened.putAgent(ownOnly)
    opened.putThread(thread('t_0000000000000005', ownOnly))
    expect(missingAgentsOffer.value?.agents.map((agent) => agent.name)).toEqual(['brander'])
  })
})
