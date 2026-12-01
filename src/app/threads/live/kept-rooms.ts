import type { EditorStore } from '@/app/editor/active-store'

import { threadsDocumentStore } from './documents'
import type { ThreadsRoom } from './room'
import { shareThreads } from './sharing'
import { forgetStep } from './step'

/*
 * The Cloud documents whose threads rooms this page stays in while one of its tabs has them
 * (fork): the thread list follows the tab in front, but a document whose agents work behind
 * another tab keeps sending their work to everyone in its room, and hearing theirs. Each until no
 * tab has the document, or it moves. Only for documents whose agents this person directs; a room
 * this person only reads is left with its tab (`session.ts`).
 */

type KeptRoom = { stop: (() => void) | null; left: boolean }

const kept = new Map<string, KeptRoom>()

/** Whether this page is in, or joining, the document's threads room it keeps. */
export function keptRoom(documentId: string): boolean {
  return kept.has(documentId)
}

/** Joins a document's threads room, once, and stays in it while a tab has the document. */
export function keepRoom(
  store: EditorStore,
  opened: ThreadsRoom,
  hooks: { refresh: () => void; lookAgain: () => void; backInStep: () => void }
): void {
  const { documentId } = opened
  if (kept.has(documentId)) return
  const entry: KeptRoom = { stop: null, left: false }
  kept.set(documentId, entry)
  void (async () => {
    const stop = await shareThreads(store, opened, { ...hooks, stillOpen: () => !entry.left })
    if (entry.left) stop?.()
    else entry.stop = stop
    // No room to join: the next time the document comes to the front tries again.
    if (!stop && kept.get(documentId) === entry) kept.delete(documentId)
  })()
}

/** Leaves a document's threads room this page stayed in. */
export function leaveKeptRoom(documentId: string): void {
  const entry = kept.get(documentId)
  if (!entry) return
  entry.left = true
  entry.stop?.()
  kept.delete(documentId)
  forgetStep(documentId)
}

/** Leaves the rooms of documents no tab of this page has any more. */
export function leaveClosedRooms(): void {
  for (const documentId of kept.keys())
    if (!threadsDocumentStore(documentId)) leaveKeptRoom(documentId)
}
