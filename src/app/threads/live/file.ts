import { isEqual } from 'es-toolkit'
import * as v from 'valibot'
import { watchEffect } from 'vue'

import type { PluginDataEntry, SceneGraph } from '@open-pencil/scene-graph'
import {
  jsonPluginDataField,
  readPluginData,
  withPluginData
} from '@open-pencil/scene-graph/plugin-data'
import {
  agentDefSchema,
  runRecordSchema,
  threadRecordSchema,
  transcriptLineSchema
} from '@open-pencil/threads/protocol'

import { getTabsSnapshot } from '@/app/tabs'

import { keepsThreadsCopy, ownsCloudDocument, type ThreadsDocumentStore } from './access'
import type { ThreadsRoom } from './room'

/** How the threads travel inside the file (06 §2.3): one JSON value on the DOCUMENT node. */
const threadsSnapshotSchema = v.object({
  v: v.literal(1),
  threads: v.array(threadRecordSchema),
  lines: v.record(v.string(), v.array(transcriptLineSchema)),
  agents: v.array(agentDefSchema),
  runs: v.optional(v.array(runRecordSchema)),
  /** Lines taken back, so a machine that still has them drops them too. */
  removed: v.optional(v.array(v.string())),
  /** The version of the bundled agents the document was given, so a removed one stays removed. */
  templates: v.optional(v.number()),
  /** What the document adds to its agents' instructions, by agent ID (issue #5, fork). */
  prompts: v.optional(v.record(v.string(), v.string()))
})
export type ThreadsSnapshot = v.InferOutput<typeof threadsSnapshotSchema>

const threadsSnapshotField = jsonPluginDataField(
  'threadsSnapshot',
  'bookkeeping',
  threadsSnapshotSchema
)

/** How long the copy in the file waits for the threads to settle, so a streaming run writes it once. */
const WRITE_DELAY_MS = 1000

/** A snapshot of threads, or null for a value that does not read as one. */
export function readThreadsSnapshot(value: unknown): ThreadsSnapshot | null {
  const parsed = v.safeParse(threadsSnapshotSchema, value)
  return parsed.success ? parsed.output : null
}

export function snapshotOf(room: ThreadsRoom): ThreadsSnapshot {
  const threads = room.threads()
  return {
    v: 1,
    threads,
    lines: Object.fromEntries(threads.map((thread) => [thread.id, room.lines(thread.id)])),
    agents: room.agents(),
    runs: threads.flatMap((thread) => room.runs(thread.id)),
    removed: room.removedLines(),
    templates: room.templatesGiven(),
    prompts: room.agentPrompts()
  }
}

/**
 * Brings in the threads a file carries: threads it has and this machine does not, or has newer;
 * lines by their IDs, so nothing doubles; agents this machine lacks.
 */
export function importThreadsFromDocument(graph: SceneGraph, room: ThreadsRoom) {
  const snapshot = threadsSnapshotIn(graph)
  if (snapshot) importThreadsSnapshot(room, snapshot)
}

/** The copy of the threads a document's file carries, if any. */
export function threadsSnapshotIn(graph: SceneGraph): ThreadsSnapshot | null {
  const root = graph.getNode(graph.rootId)
  return readPluginData(root?.pluginData, threadsSnapshotField) ?? null
}

/** What the file adds to its agents' instructions, where the document has not added its own. */
function importPrompts(room: ThreadsRoom, snapshot: ThreadsSnapshot) {
  for (const [agentId, prompt] of Object.entries(snapshot.prompts ?? {}))
    if (!room.agentPrompt(agentId)) room.setAgentPrompt(agentId, prompt)
}

/** Brings a snapshot of threads into `room`, as a file's copy comes in. */
export function importThreadsSnapshot(room: ThreadsRoom, snapshot: ThreadsSnapshot) {
  room.doc.transact(() => {
    // A copy from before it said so was given them all: its agents are the document's, and it
    // gets no more (`giveTemplates`).
    room.markTemplatesGiven(snapshot.templates ?? 1)
    importPrompts(room, snapshot)
    const used = new Set([...room.threads(), ...snapshot.threads].map((thread) => thread.agent))
    for (const agent of snapshot.agents) {
      if (room.agent(agent.id)) continue
      // The template a fresh machine starts with gives way to the file's agent of the same name.
      const twin = room.agents().find((local) => local.name === agent.name)
      if (twin && !used.has(twin.id)) room.removeAgent(twin.id)
      if (!twin || !used.has(twin.id)) room.putAgent(agent)
    }
    const removed = new Set(snapshot.removed)
    for (const thread of snapshot.threads) {
      const here = room.thread(thread.id)
      if (!here || here.updatedAt < thread.updatedAt) room.putThread(thread)
      // An exchange taken back elsewhere goes here too.
      const gone = room.lines(thread.id).find((line) => removed.has(line.uuid))
      if (gone) room.truncateLines(thread.id, gone.uuid)
      room.appendLines(
        thread.id,
        (snapshot.lines[thread.id] ?? []).filter((line) => !removed.has(line.uuid))
      )
    }
    for (const run of snapshot.runs ?? []) {
      const here = room.run(run.id)
      if (!here || (!here.reverted && run.reverted)) room.putRun(run)
    }
  })
}

/** A document's plugin data with `snapshot` as its threads' copy, or with none for `undefined`. */
export function withThreadsCopy(
  pluginData: readonly PluginDataEntry[],
  snapshot: ThreadsSnapshot | undefined
) {
  return withPluginData(pluginData, threadsSnapshotField, snapshot)
}

/** Puts the room's threads in the document as its copy, at once. */
export function writeThreadsCopy(graph: SceneGraph, room: ThreadsRoom): void {
  setThreadsCopy(graph, snapshotOf(room))
}

/** Puts the threads' copy in the document, or takes it out with `undefined`; nothing if unchanged. */
function setThreadsCopy(graph: SceneGraph, snapshot: ThreadsSnapshot | undefined) {
  const root = graph.getNode(graph.rootId)
  if (!root) return
  const pluginData = withPluginData(root.pluginData, threadsSnapshotField, snapshot)
  if (!isEqual(pluginData, root.pluginData)) graph.updateNode(root.id, { pluginData })
}

/**
 * Keeps a copy of the threads in the document, which a save writes into the `.fig`, as comments
 * are kept: outside the undo history. Returns how to stop. A document kept in Cloud gets no copy:
 * its threads stay on this machine (07 §6 3-3).
 */
export function mirrorThreadsIntoDocument(
  store: ThreadsDocumentStore,
  room: ThreadsRoom
): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  const write = () => {
    timer = undefined
    if (!keepsThreadsCopy(store)) return
    // Never a copy with lines missing; reading them tells the room's observers, which write again.
    const copy = snapshotOf(room)
    if (copy.threads.every((thread) => room.unreadLines(thread.id) === 0))
      setThreadsCopy(store.graph, copy)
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

/**
 * Takes the threads' copy out of every document of this person's kept in Cloud, the moment it
 * goes there: before its first upload writes it, and before its room shares it (07 §6 3-3).
 * A document shown to view is left alone; it is not this person's to change. Returns how to stop.
 */
export function keepThreadsOffCloud(
  stores: () => readonly ThreadsDocumentStore[] = () => getTabsSnapshot().map((tab) => tab.store)
): () => void {
  return watchEffect(
    () => {
      for (const store of stores())
        if (ownsCloudDocument(store)) setThreadsCopy(store.graph, undefined)
    },
    { flush: 'sync' }
  )
}
