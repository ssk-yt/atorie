import { describe, expect, test } from 'bun:test'

import * as Y from 'yjs'

import { SceneGraph } from '@open-pencil/scene-graph'
import type { ThreadRecord, TranscriptLine } from '@open-pencil/threads/protocol'

import { importThreadsFromDocument, mirrorThreadsIntoDocument } from '@/app/threads/live/file'
import { threadsRoom } from '@/app/threads/live/room'

const RECORD: ThreadRecord = {
  id: 't_0123456789abcdef',
  agent: 'a_00000001',
  agentName: 'designer',
  anchors: [],
  title: 'Button',
  state: 'complete',
  origin: { kind: 'user', by: 'sskyt' },
  cli: 'claude',
  settings: {},
  sessions: {},
  createdBy: 'sskyt',
  createdAt: '2026-11-20T00:00:00.000Z',
  updatedAt: '2026-11-20T00:00:00.000Z'
}
const LINE: TranscriptLine = {
  uuid: 'u1',
  cli: 'claude',
  type: 'user',
  author: 'sskyt',
  ts: '2026-11-20T00:00:00.000Z',
  raw: '{"type":"user"}'
}

async function roomWith(records: ThreadRecord[], lines: TranscriptLine[]) {
  const room = threadsRoom('d_0123456789abcdef', new Y.Doc(), Promise.resolve())
  await room.ready
  for (const record of records) room.putThread(record)
  room.appendLines(RECORD.id, lines)
  return room
}

describe('threads kept in the document', () => {
  test('a document carries its threads to another machine', async () => {
    const graph = new SceneGraph()
    const here = await roomWith([], [])
    const stop = mirrorThreadsIntoDocument(graph, here)
    here.putThread(RECORD)
    here.appendLines(RECORD.id, [LINE])
    // Stopping writes what is still waiting, as closing the document does; later changes stay out.
    stop()
    here.putThread({ ...RECORD, title: 'changed' })

    const there = await roomWith([], [])
    importThreadsFromDocument(graph, there)
    expect(there.thread(RECORD.id)?.title).toBe('Button')
    expect(there.lines(RECORD.id).map((line) => line.uuid)).toEqual(['u1'])
    expect(there.agents().map((agent) => agent.id)).toEqual(here.agents().map((agent) => agent.id))
  })

  test('bringing a document in twice doubles nothing and keeps newer threads', async () => {
    const graph = new SceneGraph()
    const writer = await roomWith([RECORD], [LINE])
    const stop = mirrorThreadsIntoDocument(graph, writer)
    writer.putThread({ ...RECORD, title: 'touch' })
    stop()

    const reader = await roomWith(
      [{ ...RECORD, title: 'newer here', updatedAt: '2026-11-21T00:00:00.000Z' }],
      [LINE]
    )
    importThreadsFromDocument(graph, reader)
    importThreadsFromDocument(graph, reader)
    expect(reader.thread(RECORD.id)?.title).toBe('newer here')
    expect(reader.lines(RECORD.id)).toHaveLength(1)
  })
})
