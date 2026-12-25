import * as v from 'valibot'

import type { EditorStore } from '@/app/editor/active-store'

import { live } from './state'

/*
 * Messages sent from this page whose runs have not ended, so one sent by mistake can be taken
 * back with Escape before its agent begins (fork, 05 §5.6; `takeback.ts`).
 */

/** A message sent from this page, until its run ends. */
export interface SentMessage {
  store: EditorStore
  /** You, as the message names you. */
  author: string
  /** Stops it on its way, while the Companion has not been asked to run it. */
  abort: AbortController
  /** The run the Companion gave it, or null when it never went. */
  accepted: Promise<string | null>
  /** The same run, once known. */
  runId?: string
  /** When the Companion gave it. */
  acceptedAt?: number
  /** Takes it off the conversation on screen, and puts its words back in the composer. */
  putBack(): void
}

/** The last message sent from here in each thread. */
export const sentMessages = new Map<string, SentMessage>()

/** Threads a message is being taken out of; what is sent there next waits for it. */
export const takeBacks = new Map<string, Promise<void>>()

export function takenBack(threadId: string): Promise<void> {
  return takeBacks.get(threadId) ?? Promise.resolve()
}

/** Remembers a message as sent, until its run ends (`forgetSent`). */
export function noteSent(threadId: string, sent: SentMessage): void {
  const earlier = sentMessages.get(threadId)
  sentMessages.set(threadId, sent)
  live.starting.set(threadId, 0)
  void (async () => {
    const runId = await sent.accepted
    if (runId) {
      sent.runId = runId
      sent.acceptedAt = Date.now()
      // Unless it has started already, or was taken back.
      if (sentMessages.get(threadId) === sent && live.starting.has(threadId))
        live.starting.set(threadId, sent.acceptedAt)
    } else if (sentMessages.get(threadId) === sent) {
      live.starting.delete(threadId)
      sentMessages.delete(threadId)
      // Refused while the one before it runs: that one can still be taken back.
      if (earlier?.runId && live.runs.get(threadId)?.runId === earlier.runId)
        sentMessages.set(threadId, earlier)
    }
  })()
}

/** The run ended, or left this machine: undoing it is the window's own undo from here (05 §6). */
export function forgetSent(threadId: string, runId: string | undefined): void {
  if (!runId || sentMessages.get(threadId)?.runId !== runId) return
  sentMessages.delete(threadId)
  live.starting.delete(threadId)
}

const acceptedSchema = v.object({ runId: v.string() })

/** The run the Companion gave a message, from its answer. */
export function acceptedRun(answer: unknown): string | null {
  const accepted = v.safeParse(acceptedSchema, answer)
  return accepted.success ? accepted.output.runId : null
}
