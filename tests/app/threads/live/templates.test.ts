import { describe, expect, test } from 'bun:test'

import * as Y from 'yjs'

import type { AgentDef, ThreadRecord } from '@open-pencil/threads/protocol'

import { importThreadsSnapshot, snapshotOf } from '@/app/threads/live/file'
import { threadsRoom, type ThreadsRoom } from '@/app/threads/live/room'
import { settleAgents } from '@/app/threads/live/roster'
import { templateAgents } from '@/app/threads/live/templates'

const sync = (from: ThreadsRoom, to: ThreadsRoom) =>
  Y.applyUpdate(to.doc, Y.encodeStateAsUpdate(from.doc))

async function room(id = 'd_00000000000000c8') {
  const opened = threadsRoom(id, new Y.Doc(), Promise.resolve())
  await opened.ready
  return opened
}

const names = (of: ThreadsRoom) =>
  of
    .agents()
    .map((agent) => agent.name)
    .toSorted()

describe('the bundled agents of a shared document (07 §10 7-7, C-8)', () => {
  test('nothing is given before the document’s own threads are in', async () => {
    expect((await room()).agents()).toEqual([])
  })

  test('two machines that each settle a new document end up with one of each', async () => {
    const [first, second] = [await room(), await room()]
    settleAgents(first)
    settleAgents(second)
    sync(first, second)
    sync(second, first)
    const all = names(first)
    expect(all).toHaveLength(9)
    expect(new Set(all).size).toBe(all.length)
    expect(names(second)).toEqual(all)
  })

  test('one removed stays removed, and one changed stays changed, as another machine joins', async () => {
    const first = await room()
    settleAgents(first)
    const critic = first.agents().find((agent) => agent.name === 'critic')
    const designer = first.agents().find((agent) => agent.name === 'designer')
    if (!critic || !designer) throw new Error('no roster')
    first.removeAgent(critic.id)
    first.putAgent({ ...designer, instructions: 'changed' })

    // A machine that never opened it: it gets the room's agents first, then settles.
    const second = await room()
    sync(first, second)
    settleAgents(second)
    sync(second, first)
    for (const each of [first, second]) {
      expect(names(each)).not.toContain('critic')
      expect(each.agent(designer.id)?.instructions).toBe('changed')
    }
  })

  test('an agent made before the rename takes its skills under the new name', async () => {
    const opened = await room()
    settleAgents(opened)
    const designer = opened.agents().find((agent) => agent.name === 'designer')
    if (!designer) throw new Error('no designer')
    opened.putAgent({ ...designer, skills: ['openfigma/review', 'openfigma/animate'] })
    settleAgents(opened)
    const renamed = opened.agent(designer.id)
    expect(renamed?.skills).toEqual(['atorie/review', 'atorie/animate'])
    expect(renamed?.updatedAt).toBe(designer.updatedAt)
  })

  test('a file’s copy says which bundled agents it was given', async () => {
    const first = await room()
    settleAgents(first)
    const critic = first.agents().find((agent) => agent.name === 'critic')
    if (critic) first.removeAgent(critic.id)
    const elsewhere = await room()
    importThreadsSnapshot(elsewhere, snapshotOf(first))
    settleAgents(elsewhere)
    expect(names(elsewhere)).toEqual(names(first))
    expect(names(elsewhere)).not.toContain('critic')
  })

  test('a file’s copy carries what the document adds to its agents (issue #5)', async () => {
    const first = await room()
    settleAgents(first)
    const designer = first.agents().find((agent) => agent.name === 'designer')
    if (!designer) throw new Error('no designer')
    first.setAgentPrompt(designer.id, 'Keep it calm.')
    const elsewhere = await room()
    elsewhere.setAgentPrompt('a_00000001', 'Its own.')
    importThreadsSnapshot(elsewhere, {
      ...snapshotOf(first),
      prompts: { ...first.agentPrompts(), a_00000001: 'The file’s.' }
    })
    expect(elsewhere.agentPrompt(designer.id)).toBe('Keep it calm.')
    // One the document added itself stays.
    expect(elsewhere.agentPrompt('a_00000001')).toBe('Its own.')
  })

  test('a document given the bundled agents once never gets more', async () => {
    const opened = await room()
    opened.markTemplatesGiven(1)
    opened.putAgent(templateAgents()[0] as AgentDef)
    settleAgents(opened)
    expect(names(opened)).toEqual([templateAgents()[0]?.name])
  })
})

describe('agents that share a name (C-8)', () => {
  const designer = templateAgents().find((agent) => agent.name === 'designer')
  if (!designer) throw new Error('no designer')
  const twin = (id: string, updatedAt = designer.updatedAt) => ({ ...designer, id, updatedAt })
  const thread = (id: string, agent: string): ThreadRecord => ({
    id,
    agent,
    agentName: 'designer',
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
  const designers = (of: ThreadsRoom) =>
    of
      .agents()
      .filter((agent) => agent.name === 'designer')
      .map((agent) => agent.id)

  test('become one: the one a thread uses stays, and the other threads follow it', async () => {
    const opened = await room()
    for (const agent of [twin('a_000000aa'), twin('a_000000bb', 'z'), designer, twin('a_000000cc')])
      opened.putAgent(agent)
    opened.putThread(thread('t_0000000000000001', 'a_000000aa'))
    opened.putThread(thread('t_0000000000000002', 'a_000000bb'))
    opened.putConfig({ ...opened.config(), defaultAgent: 'a_000000cc' })
    settleAgents(opened)

    expect(designers(opened)).toEqual(['a_000000bb'])
    expect(opened.threads().map((record) => record.agent)).toEqual(['a_000000bb', 'a_000000bb'])
    expect(opened.config().defaultAgent).toBe('a_000000bb')
  })

  test('with no thread using any, the bundled one stays', async () => {
    const opened = await room()
    for (const agent of [twin('a_000000aa'), designer, twin('a_000000cc')]) opened.putAgent(agent)
    settleAgents(opened)
    expect(designers(opened)).toEqual([designer.id])
  })
})
