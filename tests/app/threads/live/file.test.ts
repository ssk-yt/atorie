import { afterEach, describe, expect, test } from 'bun:test'

import { shallowRef } from 'vue'
import * as Y from 'yjs'

import { SceneGraph } from '@open-pencil/scene-graph'
import type { ThreadRecord, TranscriptLine } from '@open-pencil/threads/protocol'

import type { StorageDocumentBinding } from '@/app/integrations/storage/types'
import { tellThreadsAboutCloud, type ThreadsDocumentStore } from '@/app/threads/live/access'
import {
  importThreadsFromDocument,
  keepThreadsOffCloud,
  mirrorThreadsIntoDocument
} from '@/app/threads/live/file'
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

const CLOUD: StorageDocumentBinding = { providerId: 'cloud', documentId: 'doc1' }

/** A tab's document as threads read it, kept wherever `binding` says. */
function documentIn(graph: SceneGraph, binding = shallowRef<StorageDocumentBinding | null>(null)) {
  return { graph, getStorageBinding: () => binding.value, binding }
}

/** Whether the document carries a copy of threads, whatever its shape. */
const hasThreadsCopy = (graph: SceneGraph) =>
  (graph.getNode(graph.rootId)?.pluginData ?? []).some((entry) => entry.key === 'threadsSnapshot')

const viewed = new Set<ThreadsDocumentStore>()
tellThreadsAboutCloud({
  isCloudBinding: (binding) => binding?.providerId === 'cloud',
  viewsCloudDocument: (store) => viewed.has(store)
})
afterEach(() => viewed.clear())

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
    const stop = mirrorThreadsIntoDocument(documentIn(graph), here)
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
    const stop = mirrorThreadsIntoDocument(documentIn(graph), writer)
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

describe('threads stay off Cloud (07 §6 3-3)', () => {
  test('a document kept in Cloud gets no copy of its threads', async () => {
    const graph = new SceneGraph()
    const document = documentIn(graph, shallowRef<StorageDocumentBinding | null>(CLOUD))
    const room = await roomWith([], [])
    const stop = mirrorThreadsIntoDocument(document, room)
    room.putThread(RECORD)
    stop()
    expect(hasThreadsCopy(graph)).toBe(false)
  })

  test('a document shown to view gets no copy of its threads', async () => {
    const graph = new SceneGraph()
    const document = documentIn(graph)
    viewed.add(document)
    const room = await roomWith([], [])
    const stop = mirrorThreadsIntoDocument(document, room)
    room.putThread(RECORD)
    stop()
    expect(hasThreadsCopy(graph)).toBe(false)
  })

  test('the copy leaves a document the moment it goes to Cloud, before anything saves it', async () => {
    const graph = new SceneGraph()
    const document = documentIn(graph)
    const room = await roomWith([RECORD], [LINE])
    const stopMirroring = mirrorThreadsIntoDocument(document, room)
    room.putThread({ ...RECORD, title: 'touch' })
    stopMirroring()
    expect(hasThreadsCopy(graph)).toBe(true)

    const stop = keepThreadsOffCloud(() => [document])
    document.binding.value = CLOUD
    // Synchronously: a save to Cloud writes the bytes right after it sets where they go.
    expect(hasThreadsCopy(graph)).toBe(false)
    stop()
  })

  test('a document shown to view is left as it is', async () => {
    const graph = new SceneGraph()
    const document = documentIn(graph)
    const room = await roomWith([RECORD], [LINE])
    const stopMirroring = mirrorThreadsIntoDocument(document, room)
    room.putThread({ ...RECORD, title: 'touch' })
    stopMirroring()

    viewed.add(document)
    document.binding.value = CLOUD
    const stop = keepThreadsOffCloud(() => [document])
    expect(hasThreadsCopy(graph)).toBe(true)
    stop()
  })
})
