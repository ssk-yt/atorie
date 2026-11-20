import * as v from 'valibot'

import type { SceneGraph } from '@open-pencil/scene-graph'
import {
  jsonPluginDataField,
  readPluginData,
  withPluginData
} from '@open-pencil/scene-graph/plugin-data'
import {
  agentDefSchema,
  threadRecordSchema,
  transcriptLineSchema
} from '@open-pencil/threads/protocol'

import type { ThreadsRoom } from './room'

/** How the threads travel inside the file (06 §2.3): one JSON value on the DOCUMENT node. */
const threadsSnapshotSchema = v.object({
  v: v.literal(1),
  threads: v.array(threadRecordSchema),
  lines: v.record(v.string(), v.array(transcriptLineSchema)),
  agents: v.array(agentDefSchema)
})
type ThreadsSnapshot = v.InferOutput<typeof threadsSnapshotSchema>

const threadsSnapshotField = jsonPluginDataField(
  'threadsSnapshot',
  'bookkeeping',
  threadsSnapshotSchema
)

/** How long the copy in the file waits for the threads to settle, so a streaming run writes it once. */
const WRITE_DELAY_MS = 1000

function snapshotOf(room: ThreadsRoom): ThreadsSnapshot {
  const threads = room.threads()
  return {
    v: 1,
    threads,
    lines: Object.fromEntries(threads.map((thread) => [thread.id, room.lines(thread.id)])),
    agents: room.agents()
  }
}

/**
 * Brings in the threads a file carries: threads it has and this machine does not, or has newer;
 * lines by their IDs, so nothing doubles; agents this machine lacks.
 */
export function importThreadsFromDocument(graph: SceneGraph, room: ThreadsRoom) {
  const root = graph.getNode(graph.rootId)
  const snapshot = readPluginData(root?.pluginData, threadsSnapshotField)
  if (!snapshot) return
  room.doc.transact(() => {
    const used = new Set([...room.threads(), ...snapshot.threads].map((thread) => thread.agent))
    for (const agent of snapshot.agents) {
      if (room.agent(agent.id)) continue
      // The template a fresh machine starts with gives way to the file's agent of the same name.
      const twin = room.agents().find((local) => local.name === agent.name)
      if (twin && !used.has(twin.id)) room.removeAgent(twin.id)
      if (!twin || !used.has(twin.id)) room.putAgent(agent)
    }
    for (const thread of snapshot.threads) {
      const here = room.thread(thread.id)
      if (!here || here.updatedAt < thread.updatedAt) room.putThread(thread)
      room.appendLines(thread.id, snapshot.lines[thread.id] ?? [])
    }
  })
}

/**
 * Keeps a copy of the threads in the document, which a save writes into the `.fig`, as comments
 * are kept: outside the undo history. Returns how to stop. A document shared through Cloud keeps
 * its threads in the threads sync room instead (06 §2.0), so it is not written there (phase 4).
 */
export function mirrorThreadsIntoDocument(graph: SceneGraph, room: ThreadsRoom): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  const write = () => {
    timer = undefined
    const root = graph.getNode(graph.rootId)
    if (!root) return
    graph.updateNode(root.id, {
      pluginData: withPluginData(root.pluginData, threadsSnapshotField, snapshotOf(room))
    })
  }
  const stop = room.observe(() => {
    clearTimeout(timer)
    timer = setTimeout(write, WRITE_DELAY_MS)
  })
  return () => {
    stop()
    if (timer !== undefined) {
      clearTimeout(timer)
      write()
    }
  }
}
