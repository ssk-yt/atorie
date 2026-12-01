import * as v from 'valibot'

import { runIdSchema, threadIdSchema } from '@open-pencil/threads/protocol'

import type { CollabAction } from '@/app/collab/transport/types'

import { PEER_ID } from './peer'

/*
 * A run's reply as it is written, between the machines in a document's threads room (03 §4.3,
 * 07 §10 7-8): the app of the machine running it sends what its Companion streams, and the others
 * show it until the transcript line lands in the shared threads. Nothing of it is saved.
 */

/** The longest text one message carries, as for agent previews; a longer delta is split. */
export const MAX_THREAD_STREAM_TEXT = 16_384
const MAX_TOOL_TEXT = 2_000

const peerSchema = v.pipe(v.string(), v.minLength(1), v.maxLength(128))
const toolTextSchema = v.pipe(v.string(), v.maxLength(MAX_TOOL_TEXT))
const threadStreamEventSchema = v.variant('type', [
  v.object({
    type: v.literal('run'),
    peer: peerSchema,
    threadId: threadIdSchema,
    runId: runIdSchema
  }),
  v.object({
    type: v.literal('delta'),
    peer: peerSchema,
    threadId: threadIdSchema,
    runId: runIdSchema,
    text: v.pipe(v.string(), v.maxLength(MAX_THREAD_STREAM_TEXT))
  }),
  // A tool call's name and one-line summary, never its input.
  v.object({
    type: v.literal('tool'),
    peer: peerSchema,
    threadId: threadIdSchema,
    runId: runIdSchema,
    callId: v.pipe(v.string(), v.minLength(1), v.maxLength(128)),
    name: toolTextSchema,
    detail: toolTextSchema,
    status: v.picklist(['running', 'ok', 'error']),
    summary: v.optional(toolTextSchema)
  }),
  v.object({
    type: v.literal('end'),
    peer: peerSchema,
    threadId: threadIdSchema,
    runId: runIdSchema,
    durationMs: v.pipe(v.number(), v.minValue(0))
  })
])
const threadStreamMessageSchema = v.pipe(v.string(), v.parseJson(), threadStreamEventSchema)

export type ThreadStreamEvent = v.InferOutput<typeof threadStreamEventSchema>
/** An event as this page sends it; the peer is this page's. */
export type OutgoingThreadStreamEvent = ThreadStreamEvent extends infer Event
  ? Event extends ThreadStreamEvent
    ? Omit<Event, 'peer'>
    : never
  : never

const encoder = new TextEncoder()
const decoder = new TextDecoder()

/** The messages that carry `event`: one, or a long delta's text in pieces. */
export function encodeThreadStream(event: ThreadStreamEvent): Uint8Array[] {
  if (event.type !== 'delta' || event.text.length <= MAX_THREAD_STREAM_TEXT) {
    return [encoder.encode(JSON.stringify(event))]
  }
  const messages: Uint8Array[] = []
  for (let offset = 0; offset < event.text.length; offset += MAX_THREAD_STREAM_TEXT) {
    const text = event.text.slice(offset, offset + MAX_THREAD_STREAM_TEXT)
    messages.push(encoder.encode(JSON.stringify({ ...event, text })))
  }
  return messages
}

export function decodeThreadStream(data: Uint8Array): ThreadStreamEvent | null {
  const result = v.safeParse(threadStreamMessageSchema, decoder.decode(data))
  return result.success ? result.output : null
}

/** Each threads room's stream this page is in, by document (a document behind another tab too). */
const streams = new Map<string, CollabAction>()

/**
 * Sends and hears runs over `action`, a document's threads room's stream, until the returned
 * function stops it. What arrives goes to `hear`, which decides whose it is to show.
 */
export function joinThreadStream(
  documentId: string,
  action: CollabAction,
  hear: (event: ThreadStreamEvent) => void
): () => void {
  streams.set(documentId, action)
  action[1]((data) => {
    // A message after the room was left, or for another room, is not this one's.
    if (streams.get(documentId) !== action) return
    const event = decodeThreadStream(data)
    if (event) hear(event)
  })
  return () => {
    if (streams.get(documentId) === action) streams.delete(documentId)
  }
}

/** Streams what this machine's run does to the other machines in the document's room, if any. */
export function publishThreadStream(documentId: string, event: OutgoingThreadStreamEvent): void {
  const stream = streams.get(documentId)
  if (!stream) return
  for (const message of encodeThreadStream({ ...event, peer: PEER_ID })) stream[0](message)
}
