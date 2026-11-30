import { reactive } from 'vue'

import type { RevertConflict } from '@open-pencil/core'
import type { OutgoingMessage } from '@open-pencil/threads/protocol'

import { useCollabIdentity } from '@/app/collab/identity'
import { getActiveEditorStoreOrNull, type EditorStore } from '@/app/editor/active-store'
import type { MockAttachment, MockChange, MockDraft, MockThread } from '@/app/threads/mock/store'

import { getBlob } from './blobs'
import { lastLayerChange } from './changed'
import { ageLabel, fieldLabel, valueLabel } from './labels'
import { roomAccountName } from './notices'
import { commentRef } from './outgoing'
import { restThreadAgentNow } from './resting'
import { lastExchange, previewExchange, revertExchange, threadRunning } from './revert'
import { companion, liveRoom } from './session'

/* Taking a thread's last exchange back from its window (05 §6), with the live threads. */

/** What taking each thread's last exchange back would overwrite, as last previewed. */
const previews = reactive(new Map<string, MockChange[]>())

/** You, as your messages name you: your Cloud account in its documents, else your name here. */
export function liveMe(): string {
  return roomAccountName() ?? useCollabIdentity().name.value
}

/** The thread's last exchange, when it is yours: how much it changed and what it sent out. */
export function liveExchange(thread: MockThread): { count: number; outbound: string[] } | null {
  const room = liveRoom()
  const exchange = room ? lastExchange(room, thread.id, liveMe()) : null
  return exchange && !exchange.blocked ? exchange : null
}

/**
 * Whether the thread's last exchange has settled enough to take back: its runs ended and their
 * records arrived, which happens a moment after its lines show.
 */
export function liveExchangeSettled(thread: MockThread): boolean {
  const room = liveRoom()
  return Boolean(room && liveExchange(thread) && !threadRunning(room, thread.id))
}

/** A place taking the exchange back would overwrite, as the confirmation lists it (05 §6.3). */
function shownConflict(store: EditorStore, conflict: RevertConflict): MockChange {
  const gone = conflict.field === 'layer'
  // Who changed it and when, as far as this tab saw.
  const changed = lastLayerChange(store, conflict.nodeId)
  return {
    layer: conflict.nodeName,
    prop: fieldLabel(conflict.field),
    before: gone ? '戻せません' : valueLabel(conflict.restoreTo),
    after: '',
    changedSince: {
      now: gone ? '削除' : valueLabel(conflict.current),
      by: changed?.by ?? '',
      at: changed ? ageLabel(Date.now() - changed.at) : ''
    }
  }
}

export function liveConflicts(threadId: string): MockChange[] {
  return previews.get(threadId) ?? []
}

/** Looks again at what taking the thread's last exchange back would overwrite. */
export async function previewLive(thread: MockThread): Promise<void> {
  const store = getActiveEditorStoreOrNull()
  const room = liveRoom()
  if (!store || !room) return
  const result = await previewExchange(store, room, thread.id, liveMe())
  previews.set(
    thread.id,
    (result?.conflicts ?? []).map((conflict) => shownConflict(store, conflict))
  )
}

/** What a message attached, as files again, so sending it once more attaches them anew. */
async function attachmentsOf(message: OutgoingMessage): Promise<MockAttachment[]> {
  const sent = [
    ...(message.images ?? []).map((image, index) => ({
      ...image,
      name: `image-${index + 1}`,
      kind: 'image' as const
    })),
    ...(message.files ?? []).map((file) => ({ ...file, kind: 'file' as const }))
  ]
  const restored: MockAttachment[] = []
  for (const item of sent) {
    const blob = await getBlob(item.sha256)
    if (!blob) continue
    const file = new File([Uint8Array.from(blob.bytes)], item.name, { type: blob.mediaType })
    const url = item.kind === 'image' ? URL.createObjectURL(file) : undefined
    restored.push({ name: item.name, kind: item.kind, url, file })
  }
  return restored
}

/**
 * Takes the thread's last exchange back (04 §4.4) and tells the Companion, so the agent's next
 * run resumes before it. Returns the message for the composer and the layers it was about.
 */
export async function undoLive(
  thread: MockThread,
  force: boolean
): Promise<{ draft: MockDraft; layers: string[] }> {
  const store = getActiveEditorStoreOrNull()
  const room = liveRoom()
  if (!store || !room) throw new Error('スレッドが開いていません')
  const { message } = await revertExchange(store, room, thread.id, liveMe(), force)
  previews.delete(thread.id)
  restThreadAgentNow(thread.id)
  const client = await companion()
  await client
    ?.request('threads.rewind', { documentId: room.documentId, id: thread.id })
    .catch((error: unknown) => console.warn('[threads] rewind', error))
  const draft: MockDraft = {
    text: message.text,
    attachments: await attachmentsOf(message),
    comments: (message.comments ?? []).flatMap((id) => commentRef(id) ?? []),
    excludedLayers: []
  }
  return { draft, layers: message.layers ?? [] }
}
