import { describe, expect, test } from 'bun:test'

import * as Y from 'yjs'

import { deleteAgentLive, keepConfig, saveAgentLive, showAgents } from '@/app/threads/live/agents'
import { threadsRoom } from '@/app/threads/live/room'
import { settleAgents } from '@/app/threads/live/roster'
import { agentDefs, threadConfig } from '@/app/threads/mock/agents'

async function freshRoom() {
  const room = threadsRoom('d_00000000000000aa', new Y.Doc(), Promise.resolve())
  await room.ready
  settleAgents(room)
  return room
}

describe('the Agents dialog on the document’s agents', () => {
  test('shows the document’s agents with the dialog’s tool groups', async () => {
    const room = await freshRoom()
    showAgents(room)
    const designer = agentDefs.find((def) => def.name === 'designer')
    expect(designer?.id).toMatch(/^a_[0-9a-f]{8}$/)
    expect(designer?.tools).toEqual(['read', 'edit', 'export', 'comment', 'threads', 'code'])
    expect(threadConfig.defaultAgent).toBe('designer')
  })

  test('a rename keeps the ID, so its threads follow it', async () => {
    const room = await freshRoom()
    showAgents(room)
    const designer = agentDefs.find((def) => def.name === 'designer')
    if (!designer) throw new Error('no designer')
    await saveAgentLive({ room }, { ...designer, name: 'stylist', tools: ['read', 'code'] })
    const agent = room.agents().find((candidate) => candidate.id === designer.id)
    expect(room.agents()).toHaveLength(9)
    expect<string | undefined>(agent?.id).toBe(designer.id)
    expect(agent?.name).toBe('stylist')
    expect(agent?.abilities).toEqual(['read', 'codeLayers'])
  })

  test('a new agent gets an ID of its own, and deleting takes it out', async () => {
    const room = await freshRoom()
    showAgents(room)
    const designer = agentDefs.find((def) => def.name === 'designer')
    if (!designer) throw new Error('no designer')
    await saveAgentLive({ room }, { ...designer, id: undefined, name: 'reviewer' })
    const reviewer = room.agents().find((agent) => agent.name === 'reviewer')
    expect(reviewer?.id).not.toBe(designer.id)
    await deleteAgentLive({ room }, 'reviewer')
    expect(room.agents().map((agent) => agent.name)).not.toContain('reviewer')
  })

  test('the General page writes the rules for everyone, the agent by its ID', async () => {
    const room = await freshRoom()
    showAgents(room)
    const stop = keepConfig(room)
    threadConfig.maxHops = 5
    await Promise.resolve()
    expect(room.config().maxHops).toBe(5)
    expect(room.config().defaultAgent).toBe(room.agents()[0]?.id)
    stop()
  })
})

describe('the agents a document starts with', () => {
  const ROSTER = [
    'animator',
    'builder',
    'critic',
    'designer',
    'librarian',
    'orchestrator',
    'researcher',
    'tester',
    'writer'
  ]
  const names = (room: ReturnType<typeof threadsRoom>) =>
    room
      .agents()
      .map((agent) => agent.name)
      .toSorted()

  test('a new document has the whole roster, the orchestrator orchestrating', async () => {
    const room = await freshRoom()
    expect(names(room)).toEqual(ROSTER)
    expect(room.agents().find((agent) => agent.name === 'orchestrator')?.orchestrates).toBe(true)
    expect(room.agents().find((agent) => agent.name === 'animator')?.abilities).toContain(
      'codeLayers'
    )
  })

  test('a document made with designer alone gets the others once, and a removed one stays removed', async () => {
    const doc = new Y.Doc()
    const first = threadsRoom('d_00000000000000ab', doc, Promise.resolve())
    await first.ready
    settleAgents(first)
    const designer = first.agents().find((agent) => agent.name === 'designer')
    if (!designer) throw new Error('no designer')
    // As a document from before the roster: designer only, never given the templates.
    const older = new Y.Doc()
    older.getMap('agents').set(designer.id, designer)
    const upgraded = threadsRoom('d_00000000000000ac', older, Promise.resolve())
    await upgraded.ready
    settleAgents(upgraded)
    expect(names(upgraded)).toEqual(ROSTER)
    expect(upgraded.agents().filter((agent) => agent.name === 'designer')).toHaveLength(1)

    const critic = upgraded.agents().find((agent) => agent.name === 'critic')
    if (critic) upgraded.removeAgent(critic.id)
    const reopened = threadsRoom('d_00000000000000ad', older, Promise.resolve())
    await reopened.ready
    settleAgents(reopened)
    expect(names(reopened)).not.toContain('critic')
  })
})
