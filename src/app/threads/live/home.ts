import type { SceneGraph } from '@open-pencil/scene-graph'
import { randomHex } from '@open-pencil/std/random'

import type { EditorStore } from '@/app/editor/active-store'
import { getTabsSnapshot } from '@/app/tabs'

import { isCloudDocument, keepsThreadsCopy, threadsRunIn } from './access'
import { copiedSnapshot } from './copy'
import { importThreadsSnapshot, snapshotOf, threadsSnapshotIn, writeThreadsCopy } from './file'
import {
  giveCopyThreadsId,
  settleCopiedThreadsId,
  threadsDocumentId,
  writeThreadsId
} from './identity'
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
  const kept = threadsSnapshotIn(store.graph)
  if (!kept) await room.linesReady()
  const source = kept ?? snapshotOf(room)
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

/**
 * Before a document's `.fig` is written (fork): its threads settle which document they belong to,
 * as a Save As that just made it a file needs, and a file's copy of them is brought up to date.
 */
export async function settleThreadsBeforeWrite(graph: SceneGraph): Promise<void> {
  const store = getTabsSnapshot().find((tab) => tab.store.graph === graph)?.store
  const id = store ? threadsDocumentId(store) : null
  if (!store || !id || !threadsRunIn(store)) return
  const room = openThreadsRoom(id)
  await room.ready
  if (await claimThreads(store, room)) return
  if (!keepsThreadsCopy(store)) return
  await room.linesReady()
  writeThreadsCopy(graph, room)
}
