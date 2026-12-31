import {
  useSessionStorage,
  useStorage,
  type StorageLike,
  type UseStorageOptions
} from '@vueuse/core'
import * as v from 'valibot'
import { reactive, type Ref } from 'vue'

import type { MockDraft, MockLayerRef } from '@/app/threads/mock/store'

/*
 * Messages written while a thread's agent works, which wait in line until its run ends (fork, 05
 * §5.6; `waiting-send.ts` sends them). They are this browser tab's: a page loaded again finds
 * them, without their files, and sends none of them on its own.
 */

/** A message waiting for the thread's run to end. */
export interface WaitingMessage {
  id: number
  author: string
  draft: MockDraft
  layers: MockLayerRef[]
  /** Asked to go at once: before those that only wait. */
  atOnce?: boolean
  /** Stops the run going now rather than waiting for its end. */
  now?: boolean
}

export interface WaitingLine {
  messages: WaitingMessage[]
  /** Nothing goes on its own: the run was stopped or failed, or the page was loaded again. */
  held: boolean
  /** The run ended on another machine, and what it changed is still on its way here. */
  behind?: boolean
}

export const waitingLines = reactive(new Map<string, WaitingLine>())

let lastId = 0
const KEPT_KEY = 'atorie:waiting'

const keptSchema = v.record(
  v.string(),
  v.array(
    v.object({
      author: v.string(),
      text: v.string(),
      comments: v.array(v.object({ id: v.string(), author: v.string(), text: v.string() })),
      layers: v.array(v.object({ id: v.string(), name: v.string() }))
    })
  )
)
type Kept = v.InferOutput<typeof keptSchema>

let kept: Ref<Kept> | null = null

/** What this browser tab keeps of the lines, by thread; read through its schema. */
export function keptLines(storage?: StorageLike): Ref<Kept> {
  const options: UseStorageOptions<Kept> = {
    flush: 'sync',
    serializer: {
      read(raw) {
        const parsed = v.safeParse(v.pipe(v.string(), v.parseJson(), keptSchema), raw)
        return parsed.success ? parsed.output : {}
      },
      write: (value) => JSON.stringify(value)
    }
  }
  if (storage) kept = useStorage<Kept>(KEPT_KEY, {}, storage, options)
  kept ??= useSessionStorage<Kept>(KEPT_KEY, {}, options)
  return kept
}

/** Keeps the thread's line for this browser tab; an empty one leaves nothing. */
function keep(threadId: string): void {
  const messages = waitingLines.get(threadId)?.messages ?? []
  const others = Object.entries(keptLines().value).filter(([id]) => id !== threadId)
  const line = messages.map(({ author, draft, layers }) => ({
    author,
    text: draft.text,
    comments: draft.comments.map(({ id, author: by, text }) => ({ id, author: by, text })),
    layers: layers.map(({ id, name }) => ({ id, name }))
  }))
  keptLines().value = Object.fromEntries(line.length > 0 ? [...others, [threadId, line]] : others)
}

/** Puts back what waited before the page was loaded again, held until the person says. */
export function restoreWaiting(threadId: string): void {
  if (waitingLines.has(threadId)) return
  const messages = (keptLines().value[threadId] ?? [])
    .filter(({ text }) => text.trim())
    .map(({ author, text, comments, layers }) => ({
      id: ++lastId,
      author,
      layers,
      draft: { text, comments, attachments: [], excludedLayers: [] }
    }))
  if (messages.length > 0) waitingLines.set(threadId, { messages, held: true })
}

/** Adds a message to the thread's line: last, or before the one that is `at` in it. */
export function addWaiting(
  threadId: string,
  message: Omit<WaitingMessage, 'id'>,
  at = Infinity
): void {
  const line = waitingLines.get(threadId) ?? { messages: [], held: false }
  const added = { ...message, id: ++lastId }
  waitingLines.set(threadId, {
    ...line,
    messages: [...line.messages.slice(0, at), added, ...line.messages.slice(at)]
  })
  keep(threadId)
}

/** Takes a message out of the line, to send it, to write it again, or to drop it. */
export function takeWaiting(threadId: string, id: number): WaitingMessage | null {
  const line = waitingLines.get(threadId)
  const message = line?.messages.find((candidate) => candidate.id === id)
  if (!line || !message) return null
  const messages = line.messages.filter((candidate) => candidate.id !== id)
  if (messages.length > 0) waitingLines.set(threadId, { ...line, messages })
  else waitingLines.delete(threadId)
  keep(threadId)
  return message
}

/** Holds the line, as stopping a run does: what waits must not start the agent again. */
export function holdWaiting(threadId: string): void {
  const line = waitingLines.get(threadId)
  if (!line) return
  line.held = true
  line.behind = false
  for (const message of line.messages) message.now = message.atOnce = false
}

/** Holds every line, as stopping every run does. */
export function holdAllWaiting(): void {
  for (const threadId of waitingLines.keys()) holdWaiting(threadId)
}

/** Lets the line go on. */
export function releaseWaiting(threadId: string): void {
  const line = waitingLines.get(threadId)
  if (line) line.held = false
}
