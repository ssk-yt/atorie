import * as v from 'valibot'
import { IndexeddbPersistence } from 'y-indexeddb'
import * as Y from 'yjs'

import { randomHex } from '@open-pencil/std/random'
import {
  agentDefSchema,
  threadConfigSchema,
  threadRecordSchema,
  transcriptLineSchema,
  type AgentDef,
  type ThreadConfig,
  type ThreadRecord,
  type TranscriptLine
} from '@open-pencil/threads/protocol'

/**
 * A document's threads as the threads sync room holds them (06 §2.1): the ledger, each thread's
 * transcript, and the agents. Until the document is shared it lives on this machine only, kept
 * in IndexedDB; sharing connects the same Yjs document to the Cloud room (phase 7).
 */
export interface ThreadsRoom {
  readonly documentId: string
  readonly doc: Y.Doc
  readonly ready: Promise<void>
  threads(): ThreadRecord[]
  thread(id: string): ThreadRecord | null
  putThread(record: ThreadRecord): void
  lines(threadId: string): TranscriptLine[]
  appendLines(threadId: string, lines: readonly TranscriptLine[]): number
  agent(id: string): AgentDef | null
  agents(): AgentDef[]
  putAgent(agent: AgentDef): void
  removeAgent(id: string): void
  /** The document's thread rules (04 §1.1), with the defaults for any not set yet. */
  config(): ThreadConfig
  putConfig(config: ThreadConfig): void
  /** Calls `listener` after any change to the threads, lines, or agents; returns how to stop. */
  observe(listener: () => void): () => void
}

const rooms = new Map<string, ThreadsRoom>()

/** The agent a new document starts with (04 §1.8, the `designer` template). */
function designerTemplate(): AgentDef {
  return {
    id: `a_${randomHex(4)}`,
    name: 'designer',
    description: 'レイアウトと見た目',
    color: '#7c3aed',
    runtime: 'claude',
    model: 'opus',
    effort: 'medium',
    mode: 'auto',
    abilities: ['read', 'edit', 'export', 'comment', 'threads'],
    skills: ['openfigma/review', 'openfigma/comment-triage'],
    orchestrates: false,
    replyPolicy: 'never',
    maxTurns: 40,
    instructions:
      'あなたはプロダクトデザイナーです。頼まれたレイヤーを、OpenPencil のツールで直接編集してください。',
    updatedBy: 'openfigma',
    updatedAt: new Date().toISOString()
  }
}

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

/** The threads in `doc`, once `loaded` has brought in what was kept of them. */
export function threadsRoom(documentId: string, doc: Y.Doc, loaded: Promise<unknown>): ThreadsRoom {
  const threads = doc.getMap<unknown>('threads')
  const agents = doc.getMap<unknown>('agents')
  const config = doc.getMap<unknown>('threadConfig')
  const lineArray = (threadId: string) => doc.getArray<unknown>(`threadLines:${threadId}`)

  const ready = (async () => {
    await loaded
    if (agents.size > 0) return
    const designer = designerTemplate()
    agents.set(designer.id, designer)
  })()

  const room: ThreadsRoom = {
    documentId,
    doc,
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
      const fresh = lines.filter((line) => !seen.has(line.uuid))
      if (fresh.length > 0) doc.transact(() => array.push([...fresh]))
      return array.length
    },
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
    observe(listener) {
      doc.on('update', listener)
      return () => doc.off('update', listener)
    }
  }
  return room
}
