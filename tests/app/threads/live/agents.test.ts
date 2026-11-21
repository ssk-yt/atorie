import { describe, expect, test } from 'bun:test'

import * as Y from 'yjs'

import { deleteAgentLive, keepConfig, saveAgentLive, showAgents } from '@/app/threads/live/agents'
import { threadsRoom } from '@/app/threads/live/room'
import { agentDefs, threadConfig } from '@/app/threads/mock/agents'

async function freshRoom() {
  const room = threadsRoom('d_00000000000000aa', new Y.Doc(), Promise.resolve())
  await room.ready
  return room
}

describe('the Agents dialog on the document’s agents', () => {
  test('shows the document’s agents with the dialog’s tool groups', async () => {
    const room = await freshRoom()
    showAgents(room)
    const designer = agentDefs.find((def) => def.name === 'designer')
    expect(designer?.id).toMatch(/^a_[0-9a-f]{8}$/)
    expect(designer?.tools).toEqual(['read', 'edit', 'export', 'comment', 'threads'])
    expect(threadConfig.defaultAgent).toBe('designer')
  })

  test('a rename keeps the ID, so its threads follow it', async () => {
    const room = await freshRoom()
    showAgents(room)
    const designer = agentDefs.find((def) => def.name === 'designer')
    if (!designer) throw new Error('no designer')
    saveAgentLive(room, { ...designer, name: 'stylist', tools: ['read', 'code'] })
    const [agent] = room.agents()
    expect(room.agents()).toHaveLength(1)
    expect<string | undefined>(agent?.id).toBe(designer.id)
    expect(agent?.name).toBe('stylist')
    expect(agent?.abilities).toEqual(['read', 'codeLayers'])
  })

  test('a new agent gets an ID of its own, and deleting takes it out', async () => {
    const room = await freshRoom()
    showAgents(room)
    const designer = agentDefs.find((def) => def.name === 'designer')
    if (!designer) throw new Error('no designer')
    saveAgentLive(room, { ...designer, id: undefined, name: 'critic' })
    expect(
      room
        .agents()
        .map((agent) => agent.name)
        .toSorted()
    ).toEqual(['critic', 'designer'])
    deleteAgentLive(room, 'critic')
    expect(room.agents().map((agent) => agent.name)).toEqual(['designer'])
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
