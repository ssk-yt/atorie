import * as Y from 'yjs'

import type { EditorStore } from '@/app/editor/active-store'
import { toast } from '@/app/shell/ui'

import { isCloudDocument, joinThreadsRoom, threadsRunIn } from './access'
import { blobsNamed, shareKeptBlobs, useThreadBlobStore } from './blobs'
import { watchPeers } from './liveness'
import { useNoticeLink } from './notices'
import { hearThreadStream } from './notifications'
import { sharePresence } from './presence'
import type { ThreadsRoom } from './room'
import { settleAgents } from './roster'
import { awaitStep, followStep, forgetStep, stepLost, THREADS_FULL } from './step'
import { joinThreadStream } from './stream'

/** Where a person hears that the threads near what a room holds, 20 MiB on atorie.ssk.yt. */
const NEARLY_FULL_BYTES = 16 * 1024 * 1024
const toldNearlyFull = new Set<string>()

/** Says once that the threads near what their room holds, before it turns anyone away. */
function warnNearlyFull({ documentId, doc }: ThreadsRoom) {
  if (toldNearlyFull.has(documentId)) return
  if (Y.encodeStateAsUpdate(doc).byteLength < NEARLY_FULL_BYTES) return
  toldNearlyFull.add(documentId)
  toast.warning('この文書のスレッドの記録が、Cloud の上限に近づいています')
}

/**
 * Joins a Cloud document's threads to its threads room, where everyone who may read them syncs
 * (07 §10 7-7), and resolves to how to leave it, or null where there is none. Until this page's
 * copy is in step with the room, the Companion's writes wait (03 §2.1); `backInStep` runs each time
 * it is in step again. `stillOpen` says whether the page still shows the document once joined.
 */
export async function shareThreads(
  store: EditorStore,
  opened: ThreadsRoom,
  hooks: {
    stillOpen: () => boolean
    refresh: () => void
    lookAgain: () => void
    backInStep: () => void
  }
): Promise<(() => void) | null> {
  const { documentId } = opened
  if (isCloudDocument(store)) awaitStep(documentId)
  const link = await joinThreadsRoom(store, opened.doc, opened.awareness).catch(
    (error: unknown) => {
      console.warn('[threads] could not join the threads room:', error)
      return null
    }
  )
  if (!link) {
    forgetStep(documentId)
    // No room to be in step with: a Cloud without threads, or none reachable. The threads are
    // this device's, as a file's are, and their agents settle here.
    if (threadsRunIn(store)) settleAgents(opened)
    return null
  }
  if (!hooks.stillOpen()) {
    link.leave()
    return null
  }
  // Runs other machines write stream in here, as this machine's go out (03 §4.3).
  const stopStream = joinThreadStream(documentId, link.stream, (event) =>
    hearThreadStream(event, hooks.refresh, () => opened)
  )
  // The others tell from this machine's beat whether its runs still answer (03 §4.2).
  const stopPresence = sharePresence(opened.awareness)
  const stopWatching = watchPeers(opened.awareness, hooks.lookAgain, documentId)
  const stopStepping = followStep(documentId, link, hooks.backInStep)
  // Its agents settle once, when this page first has the room's: never over what others did.
  let settled = !threadsRunIn(store)
  const stopSettling = link.onStep((inStep) => {
    if (!inStep || settled) return
    settled = true
    settleAgents(opened)
    warnNearlyFull(opened)
  })
  link.onFull(() => {
    stepLost(documentId)
    if (threadsRunIn(store)) toast.error(THREADS_FULL)
  })
  // Its images and files go to the workspace with it, and come back from there (docs/06 §1.3).
  const stopBlobs = useThreadBlobStore(documentId, link.blobs)
  // Its inbox notices go through the room's Cloud (03 §5.3).
  const stopNotices = useNoticeLink(documentId, link)
  const named = opened.threads().flatMap((record) => blobsNamed(opened.lines(record.id)))
  void shareKeptBlobs(named, link.blobs).catch((error: unknown) =>
    console.warn('[threads] could not keep the threads’ images in Cloud:', error)
  )
  return () => {
    stopBlobs()
    stopNotices()
    stopPresence()
    stopWatching()
    stopStepping()
    stopSettling()
    stopStream()
    link.leave()
  }
}
