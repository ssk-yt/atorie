import type { EditorStore } from '@/app/editor/active-store'

import { isCloudDocument, joinThreadsRoom } from './access'
import { watchPeers } from './liveness'
import { hearThreadStream } from './notifications'
import { sharePresence } from './presence'
import type { ThreadsRoom } from './room'
import { awaitStep, followStep, forgetStep } from './step'
import { useThreadStream } from './stream'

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
    room: () => ThreadsRoom | null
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
    return null
  }
  if (!hooks.stillOpen()) {
    link.leave()
    return null
  }
  // Runs other machines write stream in here, as this machine's go out (03 §4.3).
  useThreadStream(link.stream, (event) => hearThreadStream(event, hooks.refresh, hooks.room))
  // The others tell from this machine's beat whether its runs still answer (03 §4.2).
  const stopPresence = sharePresence(opened.awareness)
  const stopWatching = watchPeers(opened.awareness, hooks.lookAgain)
  const stopStepping = followStep(documentId, link, hooks.backInStep)
  return () => {
    stopPresence()
    stopWatching()
    stopStepping()
    useThreadStream(null, () => undefined)
    link.leave()
  }
}
