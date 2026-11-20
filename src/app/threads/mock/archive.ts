/**
 * Archiving a thread from anywhere it shows (its row, its window): put it away, with what an
 * orchestrator started under it, and offer to bring it back in a toast.
 */
import { useCollabIdentity } from '@/app/collab/identity'
import { toast } from '@/app/shell/ui'
import { threadsLive } from '@/app/threads/enabled'
import { setArchivedLive } from '@/app/threads/live/session'

import { archiveThread, restoreThreads, type MockThread } from './store'

/** Brings threads back from the archive: in the document's threads too, when they are real. */
export function restoreArchived(ids: string[]) {
  restoreThreads(ids)
  if (threadsLive) setArchivedLive(ids, null)
}

export function archiveWithUndo(thread: MockThread) {
  const by = threadsLive ? useCollabIdentity().name.value : 'sskyt'
  const ids = archiveThread(thread.id, by)
  if (!ids.length) return
  // Everyone who edits the document sees it put away (04 §1.2).
  if (threadsLive) setArchivedLive(ids, { by, at: new Date().toISOString() })
  const more = ids.length > 1 ? `(立てたスレッド ${ids.length - 1} 本も)` : ''
  toast.info(`「${thread.title}」をアーカイブしました${more}`, {
    label: '元に戻す',
    run: (toastId) => {
      restoreArchived(ids)
      toast.remove(toastId)
    }
  })
}
