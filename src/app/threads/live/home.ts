import { randomHex } from '@open-pencil/std/random'

import type { EditorStore } from '@/app/editor/active-store'

import { isCloudDocument, threadsRunIn } from './access'
import { copiedSnapshot } from './copy'
import { importThreadsSnapshot, snapshotOf, threadsSnapshotIn, writeThreadsCopy } from './file'
import { giveCopyThreadsId, settleCopiedThreadsId, writeThreadsId } from './identity'
import { openThreadsRoom, type ThreadsRoom } from './room'

/*
 * Which document a threads room belongs to (06 §2.3, §2.5): one threads ID, one document. A
 * document becomes another one when it is saved as a file of its own from Cloud, copied, or a
 * file left behind when it moved to Cloud opens again; it then takes threads of its own, copied,
 * so the two never share a room, the Companion's records, or a CLI session.
 */

const LOCAL = 'local'

/** The document a tab shows, as a threads room names its owner. */
export function homeOf(store: EditorStore): string {
  const binding = store.getStorageBinding()
  if (binding && isCloudDocument(store)) return `cloud:${binding.documentId}`
  return binding ? `${binding.providerId}:${binding.documentId}` : LOCAL
}

/**
 * Settles who `room` belongs to as `store` opens it. A room no tab named takes this one; a file
 * moved to Cloud takes its threads along (the same room, now the Cloud document's). Any other
 * owner means `store` shows another document: it gets a new threads ID holding a copy of its own
 * file's threads, or of the room's, and the new ID is returned for the tab to open instead.
 */
export async function claimThreads(store: EditorStore, room: ThreadsRoom): Promise<string | null> {
  // Someone who only reads the threads, a guest on a link among them, takes nothing.
  if (!threadsRunIn(store)) return null
  const home = homeOf(store)
  const owner = room.home()
  if (owner === home) return null
  if (owner === null || (owner === LOCAL && home.startsWith('cloud:'))) {
    room.setHome(home)
    return null
  }
  const to = `d_${randomHex(8)}`
  // The file's own copy is what this document had; a Cloud document carries none.
  const source = threadsSnapshotIn(store.graph) ?? snapshotOf(room)
  const target = openThreadsRoom(to)
  await target.ready
  const copied = copiedSnapshot(source, true)
  if (copied) importThreadsSnapshot(target, copied)
  target.putConfig(room.config())
  target.setHome(home)
  const binding = store.getStorageBinding()
  if (binding && isCloudDocument(store)) {
    giveCopyThreadsId(binding.documentId, to)
    settleCopiedThreadsId(store)
  } else {
    // The file's copy goes under the new IDs too, or it would come back in beside them.
    writeThreadsId(store, to)
    writeThreadsCopy(store.graph, target)
  }
  return to
}
