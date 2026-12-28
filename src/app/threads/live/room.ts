import { limitAsync } from 'es-toolkit'
import * as v from 'valibot'
import { clearDocument, IndexeddbPersistence } from 'y-indexeddb'
import { Awareness } from 'y-protocols/awareness'
import * as Y from 'yjs'

import { isRecord } from '@open-pencil/std/records'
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

import { getBlob, whenBlobsChange } from './blobs'
import { readMovedLines, unpackLines, type MovedLines } from './moved'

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
  /**
   * The thread's transcript. Lines kept outside the room (`moved.ts`) are in it once read, which
   * asking for them starts; `linesReady` waits for them.
   */
  lines(threadId: string): TranscriptLine[]
  /** How many of the thread's lines are kept outside the room and not read yet. */
  unreadLines(threadId: string): number
  /**
   * Resolves once every line of the thread, or of all threads, can be read; rejects when some
   * cannot be. Whoever passes a transcript on, or cuts it, waits for this first.
   */
  linesReady(threadId?: string): Promise<void>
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
  /**
   * The agents of the document's workspace (issue #5), which take the place of its own while set,
   * or null to give back its own; observers hear of the change. Its own stay, and still say which
   * agent its threads meant by an ID of theirs.
   */
  useAgents(source: AgentSource | null): void
  /** Whether the agents are its workspace's. */
  sharesAgents(): boolean
  /** The agents the document keeps itself. */
  ownAgents(): AgentDef[]
  /** What the document adds to an agent's instructions (issue #5), or an empty string. */
  agentPrompt(agentId: string): string
  setAgentPrompt(agentId: string, text: string): void
  /** The document's thread rules (04 §1.1), with the defaults for any not set yet. */
  config(): ThreadConfig
  putConfig(config: ThreadConfig): void
  /** Every agent the document adds instructions to, by agent ID (issue #5). */
  agentPrompts(): Record<string, string>
  /**
   * The names of agents its threads ran as that someone chose not to add to the workspace the
   * document is in now (`missing-agents.ts`): nobody is asked about them again.
   */
  declinedAgents(): string[]
  declineAgents(names: string[]): void
  /** The version of the bundled agents the document was given (`templates.ts`), 0 for none. */
  templatesGiven(): number
  markTemplatesGiven(version: number): void
  /** The document the threads belong to (`cloud:<id>`, or `local`), once a tab named it. */
  home(): string | null
  setHome(home: string): void
  /** The design's restores to a version, oldest first (06 §2.4). */
  restores(): DocRestore[]
  addRestore(restore: DocRestore): void
  /**
   * Where each thread's window stands, by thread (fork): its offset from what it stands beside,
   * as `mockUI.offsets` holds it, the same for everyone who opens the document.
   */
  places(): Map<string, WindowPlace>
  setPlaces(places: ReadonlyMap<string, WindowPlace>): void
  /** Calls `listener` with the threads whose place another machine moved; returns how to stop. */
  observePlaces(listener: (ids: string[]) => void): () => void
  /** Calls `listener` after any change to the threads, lines, or agents; returns how to stop. */
  observe(listener: () => void): () => void
}

const windowPlaceSchema = v.object({
  dx: v.pipe(v.number(), v.finite()),
  dy: v.pipe(v.number(), v.finite())
})
export type WindowPlace = v.InferOutput<typeof windowPlaceSchema>

/** Agents kept elsewhere than in the document: its workspace's (issue #5). */
export interface AgentSource {
  agents(): AgentDef[]
  /** The agent a new thread starts with, or null for the first designer. */
  defaultAgent(): string | null
}

const rooms = new Map<string, ThreadsRoom>()

/** How many blobs of moved lines are read at once. */
const MOVED_CONCURRENCY = 4

/** Reads a blob the threads name, or null where it cannot be had now. */
type ReadBlob = (sha256: string) => Promise<{ bytes: Uint8Array } | null>

/** Where a document records which template agents it has been given (`templates.ts`). */
const TEMPLATES_KEY = 'agentTemplates'
/** Where the threads record which document they belong to (`home.ts`). */
const HOME_KEY = 'home'
/** Where the document keeps what it adds to each agent's instructions, by agent ID. */
const PROMPTS_KEY = 'agentPrompts'
/** Where the document keeps the agents someone chose not to add to its workspace, by name. */
const DECLINED_KEY = 'agentsDeclined'

function valid<T extends v.GenericSchema>(schema: T, value: unknown): v.InferOutput<T> | null {
  const parsed = v.safeParse(schema, value)
  return parsed.success ? parsed.output : null
}

/** A document's threads in this machine's IndexedDB, opened once per document. */
export function openThreadsRoom(documentId: string): ThreadsRoom {
  const open = rooms.get(documentId)
  if (open) return open
  const doc = new Y.Doc()
  const persistence = new IndexeddbPersistence(`atorie-threads:${documentId}`, doc)
  const room = threadsRoom(documentId, doc, persistence.whenSynced)
  rooms.set(documentId, room)
  return room
}

/** A document's threads if this page has opened them, without opening them. */
export function openedThreadsRoom(documentId: string): ThreadsRoom | undefined {
  return rooms.get(documentId)
}

/**
 * Drops a document's threads from this device, as a reader leaves them (06 §2.0): what they read
 * stays with the people who may read it, and comes again from the room next time.
 */
export async function forgetThreadsRoom(documentId: string): Promise<void> {
  rooms.get(documentId)?.doc.destroy()
  rooms.delete(documentId)
  await clearDocument(`atorie-threads:${documentId}`)
}

/** The threads in `doc`, once `loaded` has brought in what was kept of them. */
export function threadsRoom(
  documentId: string,
  doc: Y.Doc,
  loaded: Promise<unknown>,
  readBlob: ReadBlob = (sha256) => getBlob(sha256, documentId)
): ThreadsRoom {
  const threads = doc.getMap<unknown>('threads')
  const agents = doc.getMap<unknown>('agents')
  const config = doc.getMap<unknown>('threadConfig')
  const runs = doc.getMap<unknown>('threadRuns')
  const removed = doc.getMap<true>('threadLinesRemoved')
  const restores = doc.getArray<unknown>('docRestores')
  const places = doc.getMap<unknown>('threadPlaces')
  const lineArray = (threadId: string) => doc.getArray<unknown>(`threadLines:${threadId}`)

  // The bundled agents wait for the document's own threads to come in (`roster.ts`).
  const ready = loaded.then(() => undefined)
  let source: AgentSource | null = null
  /** Who hears of the room's changes besides its Yjs updates: a change of its agents' source. */
  const listeners = new Set<() => void>()
  const ownAgents = () =>
    [...agents.values()].flatMap((value) => valid(agentDefSchema, value) ?? [])

  /** Lines kept outside the room, by blob, once read. */
  const movedLines = new Map<string, TranscriptLine[]>()
  const reading = new Map<string, Promise<void>>()
  /** Blobs that could not be had; asked for again once blobs may be found where they were not. */
  const absent = new Set<string>()

  const readMoved = limitAsync(async (moved: MovedLines) => {
    const blob = await readBlob(moved.moved)
    if (!blob) throw new Error(`Moved lines ${moved.moved} cannot be read now`)
    movedLines.set(moved.moved, unpackLines(blob.bytes, moved))
    absent.delete(moved.moved)
    for (const listener of listeners) listener()
  }, MOVED_CONCURRENCY)

  function loadMoved(moved: MovedLines): Promise<void> {
    const pending = reading.get(moved.moved)
    if (pending) return pending
    const started = readMoved(moved).finally(() => reading.delete(moved.moved))
    reading.set(moved.moved, started)
    return started
  }

  /** Starts reading what `lines` could not show; the observers hear once it is there. */
  function loadBehind(moved: MovedLines) {
    if (reading.has(moved.moved) || absent.has(moved.moved)) return
    void loadMoved(moved).catch((error: unknown) => {
      absent.add(moved.moved)
      console.warn('[threads] could not read earlier lines:', error)
    })
  }

  const unreadIn = (threadId: string) =>
    lineArray(threadId)
      .toArray()
      .flatMap((value) => {
        const moved = readMovedLines(value)
        return moved && !movedLines.has(moved.moved) ? [moved] : []
      })

  /** Puts moved lines back in the transcript where `holds` finds one, so they can be cut. */
  function bringBack(threadId: string, holds: (line: TranscriptLine) => boolean) {
    const array = lineArray(threadId)
    const items = array.toArray()
    for (let index = items.length - 1; index >= 0; index--) {
      const moved = readMovedLines(items[index])
      const lines = moved && movedLines.get(moved.moved)
      if (!lines?.some(holds)) continue
      doc.transact(() => {
        array.delete(index, 1)
        array.insert(
          index,
          lines.filter((line) => !removed.has(line.uuid))
        )
      })
    }
  }

  const room: ThreadsRoom = {
    documentId,
    doc,
    awareness: new Awareness(doc),
    ready,
    threads: () => [...threads.values()].flatMap((value) => valid(threadRecordSchema, value) ?? []),
    thread: (id) => valid(threadRecordSchema, threads.get(id)),
    putThread: (record) => threads.set(record.id, record),
    lines(threadId) {
      const seen = new Set<string>()
      return lineArray(threadId)
        .toArray()
        .flatMap((value) => {
          const line = valid(transcriptLineSchema, value)
          if (line) return [line]
          const moved = readMovedLines(value)
          if (!moved) return []
          const lines = movedLines.get(moved.moved)
          if (!lines) loadBehind(moved)
          // An exchange may have been taken back while its lines were being moved.
          return lines?.filter((each) => !removed.has(each.uuid)) ?? []
        })
        .filter((line) => {
          // Two machines may have moved, or brought back, the same lines at once.
          if (seen.has(line.uuid)) return false
          seen.add(line.uuid)
          return true
        })
    },
    unreadLines: (threadId) => unreadIn(threadId).reduce((total, moved) => total + moved.count, 0),
    async linesReady(threadId) {
      const ids = threadId === undefined ? room.threads().map((thread) => thread.id) : [threadId]
      await Promise.all(ids.flatMap(unreadIn).map(loadMoved))
    },
    appendLines(threadId, lines) {
      const array = lineArray(threadId)
      const seen = new Set(room.lines(threadId).map((line) => line.uuid))
      const fresh = lines.filter((line) => !seen.has(line.uuid) && !removed.has(line.uuid))
      if (fresh.length > 0) doc.transact(() => array.push([...fresh]))
      return array.length
    },
    truncateLines(threadId, fromUuid) {
      bringBack(threadId, (line) => line.uuid === fromUuid)
      const array = lineArray(threadId)
      const items = array.toArray()
      const from = items.findIndex((value) => valid(transcriptLineSchema, value)?.uuid === fromUuid)
      if (from === -1) return 0
      const gone = items.slice(from).flatMap((value) => {
        const line = valid(transcriptLineSchema, value)
        return line ? [line] : (movedLines.get(readMovedLines(value)?.moved ?? '') ?? [])
      })
      doc.transact(() => {
        for (const line of gone) removed.set(line.uuid, true)
        array.delete(from, items.length - from)
      })
      return items.length - from
    },
    yieldRun(threadId, runId, after) {
      bringBack(threadId, (line) => line.uuid === after || line.runId === runId)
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
    agent(id) {
      const own = valid(agentDefSchema, agents.get(id))
      if (!source) return own
      // A thread from before the workspace kept them names the document's own agent.
      const shared = source.agents()
      return (
        shared.find((agent) => agent.id === id) ??
        (own ? shared.find((agent) => agent.name === own.name) : undefined) ??
        null
      )
    },
    agents: () => (source ? source.agents() : ownAgents()),
    ownAgents,
    useAgents(next) {
      source = next
      for (const listener of listeners) listener()
    },
    sharesAgents: () => source !== null,
    agentPrompt(agentId) {
      const prompts = config.get(PROMPTS_KEY)
      const prompt = isRecord(prompts) ? prompts[agentId] : undefined
      return typeof prompt === 'string' ? prompt : ''
    },
    setAgentPrompt(agentId, text) {
      const prompts = config.get(PROMPTS_KEY)
      const kept = Object.entries(isRecord(prompts) ? prompts : {}).filter(([id]) => id !== agentId)
      config.set(PROMPTS_KEY, Object.fromEntries(text.trim() ? [...kept, [agentId, text]] : kept))
    },
    putAgent: (agent) => agents.set(agent.id, agent),
    removeAgent: (id) => agents.delete(id),
    config() {
      const shared = source?.defaultAgent() ?? null
      const fallback: ThreadConfig = {
        maxHops: 3,
        defaultAgent:
          room.agents().find((agent) => agent.name === 'designer')?.id ??
          room.agents().at(0)?.id ??
          'a_00000000',
        versionBeforeLargeRuns: true
      }
      const kept =
        valid(threadConfigSchema, { ...fallback, ...Object.fromEntries(config.entries()) }) ??
        fallback
      // A workspace's agents start threads with its default, not the document's.
      return source ? { ...kept, defaultAgent: shared ?? fallback.defaultAgent } : kept
    },
    putConfig(next) {
      doc.transact(() => {
        for (const [key, value] of Object.entries(next))
          if (config.get(key) !== value) config.set(key, value)
      })
    },
    agentPrompts() {
      const prompts = config.get(PROMPTS_KEY)
      return Object.fromEntries(
        Object.entries(isRecord(prompts) ? prompts : {}).filter(
          (entry): entry is [string, string] => typeof entry[1] === 'string'
        )
      )
    },
    declinedAgents() {
      const names = config.get(DECLINED_KEY)
      return Array.isArray(names) ? names.filter((name) => typeof name === 'string') : []
    },
    declineAgents(names) {
      const kept = new Set([...room.declinedAgents(), ...names])
      if (kept.size > room.declinedAgents().length) config.set(DECLINED_KEY, [...kept])
    },
    templatesGiven() {
      const given = config.get(TEMPLATES_KEY)
      return typeof given === 'number' ? given : 0
    },
    markTemplatesGiven(version) {
      if (version > room.templatesGiven()) config.set(TEMPLATES_KEY, version)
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
    places: () =>
      new Map(
        [...places.entries()].flatMap(([id, value]) => {
          const place = valid(windowPlaceSchema, value)
          return place ? [[id, place] as const] : []
        })
      ),
    setPlaces(next) {
      doc.transact(() => {
        for (const [id, place] of next) places.set(id, { dx: place.dx, dy: place.dy })
      })
    },
    observePlaces(listener) {
      const hear = (event: Y.YMapEvent<unknown>) => {
        if (!event.transaction.local) listener([...event.keysChanged])
      }
      places.observe(hear)
      return () => places.unobserve(hear)
    },
    observe(listener) {
      doc.on('update', listener)
      listeners.add(listener)
      const stopBlobs = whenBlobsChange(() => {
        if (absent.size === 0) return
        absent.clear()
        listener()
      })
      return () => {
        doc.off('update', listener)
        listeners.delete(listener)
        stopBlobs()
      }
    }
  }
  return room
}
