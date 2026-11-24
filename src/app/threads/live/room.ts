import * as v from 'valibot'
import { clearDocument, IndexeddbPersistence } from 'y-indexeddb'
import { Awareness } from 'y-protocols/awareness'
import * as Y from 'yjs'

import {
  agentDefSchema,
  readDocRestore,
  runRecordSchema,
  threadConfigSchema,
  threadRecordSchema,
  transcriptLineSchema,
  type AgentDef,
  type DocRestore,
  type RunRecord,
  type ThreadConfig,
  type ThreadRecord,
  type TranscriptLine
} from '@open-pencil/threads/protocol'

import { AGENT_TEMPLATES_VERSION, templateAgents } from './templates'

/**
 * A document's threads as the threads sync room holds them (06 §2.1): the ledger, each thread's
 * transcript, and the agents. Until the document is shared it lives on this machine only, kept
 * in IndexedDB; sharing connects the same Yjs document to the Cloud room (phase 7).
 */
export interface ThreadsRoom {
  readonly documentId: string
  readonly doc: Y.Doc
  /**
   * Presence among the machines in the document's threads room (03 §4.2), which carries this
   * machine's runs while it is in one (07 §10 7-8).
   */
  readonly awareness: Awareness
  readonly ready: Promise<void>
  threads(): ThreadRecord[]
  thread(id: string): ThreadRecord | null
  putThread(record: ThreadRecord): void
  lines(threadId: string): TranscriptLine[]
  /** Adds lines not there yet, by ID; a line an exchange taken back removed stays out. */
  appendLines(threadId: string, lines: readonly TranscriptLine[]): number
  /** Removes a line and every line after it (taking an exchange back, 04 §4.4); returns how many. */
  truncateLines(threadId: string, fromUuid: string): number
  /**
   * What a run that lost its lock to a takeover leaves (03 §2.7): its lines after `after`, the
   * last line the machine that took it had, go (all of them without it), except the person's
   * message, which stays as unanswered. Returns how many lines remain.
   */
  yieldRun(threadId: string, runId: string, after: string | undefined): number
  /** Lines taken back, by ID, so a copy that still has them does not bring them back. */
  removedLines(): string[]
  runs(threadId: string): RunRecord[]
  run(id: string): RunRecord | null
  putRun(record: RunRecord): void
  agent(id: string): AgentDef | null
  agents(): AgentDef[]
  putAgent(agent: AgentDef): void
  removeAgent(id: string): void
  /** The document's thread rules (04 §1.1), with the defaults for any not set yet. */
  config(): ThreadConfig
  putConfig(config: ThreadConfig): void
  /** The document the threads belong to (`cloud:<id>`, or `local`), once a tab named it. */
  home(): string | null
  setHome(home: string): void
  /** The design's restores to a version, oldest first (06 §2.4). */
  restores(): DocRestore[]
  addRestore(restore: DocRestore): void
  /** Calls `listener` after any change to the threads, lines, or agents; returns how to stop. */
  observe(listener: () => void): () => void
}

const rooms = new Map<string, ThreadsRoom>()

/** Where a document records which template agents it has been given (`templates.ts`). */
const TEMPLATES_KEY = 'agentTemplates'
/** Where the threads record which document they belong to (`home.ts`). */
const HOME_KEY = 'home'

function valid<T extends v.GenericSchema>(schema: T, value: unknown): v.InferOutput<T> | null {
  const parsed = v.safeParse(schema, value)
  return parsed.success ? parsed.output : null
}

/** A document's threads in this machine's IndexedDB, opened once per document. */
export function openThreadsRoom(documentId: string): ThreadsRoom {
  const open = rooms.get(documentId)
  if (open) return open
  const doc = new Y.Doc()
  const persistence = new IndexeddbPersistence(`openfigma-threads:${documentId}`, doc)
  const room = threadsRoom(documentId, doc, persistence.whenSynced)
  rooms.set(documentId, room)
  return room
}

/**
 * Drops a document's threads from this device, as a reader leaves them (06 §2.0): what they read
 * stays with the people who may read it, and comes again from the room next time.
 */
export async function forgetThreadsRoom(documentId: string): Promise<void> {
  rooms.get(documentId)?.doc.destroy()
  rooms.delete(documentId)
  await clearDocument(`openfigma-threads:${documentId}`)
}

/** The threads in `doc`, once `loaded` has brought in what was kept of them. */
export function threadsRoom(documentId: string, doc: Y.Doc, loaded: Promise<unknown>): ThreadsRoom {
  const threads = doc.getMap<unknown>('threads')
  const agents = doc.getMap<unknown>('agents')
  const config = doc.getMap<unknown>('threadConfig')
  const runs = doc.getMap<unknown>('threadRuns')
  const removed = doc.getMap<true>('threadLinesRemoved')
  const restores = doc.getArray<unknown>('docRestores')
  const lineArray = (threadId: string) => doc.getArray<unknown>(`threadLines:${threadId}`)

  const ready = (async () => {
    await loaded
    // Once per template version: the agents a document lacks by name join it, so documents made
    // before them get them too, and one removed afterwards stays removed.
    const seeded = config.get(TEMPLATES_KEY)
    if (typeof seeded === 'number' && seeded >= AGENT_TEMPLATES_VERSION) return
    const names = new Set(
      [...agents.values()].flatMap((value) => valid(agentDefSchema, value)?.name ?? [])
    )
    doc.transact(() => {
      for (const agent of templateAgents()) {
        if (!names.has(agent.name)) agents.set(agent.id, agent)
      }
      config.set(TEMPLATES_KEY, AGENT_TEMPLATES_VERSION)
    })
  })()

  const room: ThreadsRoom = {
    documentId,
    doc,
    awareness: new Awareness(doc),
    ready,
    threads: () => [...threads.values()].flatMap((value) => valid(threadRecordSchema, value) ?? []),
    thread: (id) => valid(threadRecordSchema, threads.get(id)),
    putThread: (record) => threads.set(record.id, record),
    lines: (threadId) =>
      lineArray(threadId)
        .toArray()
        .flatMap((value) => valid(transcriptLineSchema, value) ?? []),
    appendLines(threadId, lines) {
      const array = lineArray(threadId)
      const seen = new Set(room.lines(threadId).map((line) => line.uuid))
      const fresh = lines.filter((line) => !seen.has(line.uuid) && !removed.has(line.uuid))
      if (fresh.length > 0) doc.transact(() => array.push([...fresh]))
      return array.length
    },
    truncateLines(threadId, fromUuid) {
      const array = lineArray(threadId)
      const items = array.toArray()
      const from = items.findIndex((value) => valid(transcriptLineSchema, value)?.uuid === fromUuid)
      if (from === -1) return 0
      const gone = items.slice(from).flatMap((value) => valid(transcriptLineSchema, value) ?? [])
      doc.transact(() => {
        for (const line of gone) removed.set(line.uuid, true)
        array.delete(from, items.length - from)
      })
      return items.length - from
    },
    yieldRun(threadId, runId, after) {
      const array = lineArray(threadId)
      const items = array.toArray()
      const lines = items.map((value) => valid(transcriptLineSchema, value))
      const cut = after === undefined ? -1 : lines.findIndex((line) => line?.uuid === after)
      doc.transact(() => {
        // From the end, so the indices before stay where they were.
        for (let index = lines.length - 1; index > cut; index--) {
          const line = lines[index]
          if (!line || line.runId !== runId || line.notice) continue
          array.delete(index, 1)
          if (line.author === undefined) removed.set(line.uuid, true)
          // Never in the CLI's session from here, so whoever goes on is not misled.
          else
            array.insert(index, [
              { ...line, raw: '{"type":"system"}', notice: { kind: 'unanswered' } }
            ])
        }
      })
      return array.length
    },
    removedLines: () => [...removed.keys()],
    runs: (threadId) =>
      [...runs.values()]
        .flatMap((value) => valid(runRecordSchema, value) ?? [])
        .filter((record) => record.threadId === threadId)
        .toSorted((a, b) => a.seq - b.seq),
    run: (id) => valid(runRecordSchema, runs.get(id)),
    putRun: (record) => runs.set(record.id, record),
    agent: (id) => valid(agentDefSchema, agents.get(id)),
    agents: () => [...agents.values()].flatMap((value) => valid(agentDefSchema, value) ?? []),
    putAgent: (agent) => agents.set(agent.id, agent),
    removeAgent: (id) => agents.delete(id),
    config() {
      const fallback: ThreadConfig = {
        maxHops: 3,
        defaultAgent:
          room.agents().find((agent) => agent.name === 'designer')?.id ??
          room.agents().at(0)?.id ??
          'a_00000000',
        versionBeforeLargeRuns: true
      }
      return (
        valid(threadConfigSchema, { ...fallback, ...Object.fromEntries(config.entries()) }) ??
        fallback
      )
    },
    putConfig(next) {
      doc.transact(() => {
        for (const [key, value] of Object.entries(next))
          if (config.get(key) !== value) config.set(key, value)
      })
    },
    home() {
      const home = config.get(HOME_KEY)
      return typeof home === 'string' ? home : null
    },
    setHome: (home) => config.set(HOME_KEY, home),
    restores: () =>
      restores
        .toArray()
        .flatMap((value) => readDocRestore(value) ?? [])
        .toSorted((a, b) => a.at.localeCompare(b.at)),
    addRestore: (restore) => restores.push([restore]),
    observe(listener) {
      doc.on('update', listener)
      return () => doc.off('update', listener)
    }
  }
  return room
}
