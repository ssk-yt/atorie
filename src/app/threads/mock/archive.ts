/**
 * Archiving a thread from anywhere it shows (its row, its window): put it away, with what an
 * orchestrator started under it, and offer to bring it back in a toast.
 */
import { toast } from '@/app/shell/ui'

import { archiveThread, restoreThreads, type MockThread } from './store'

export function archiveWithUndo(thread: MockThread) {
  const ids = archiveThread(thread.id, 'sskyt')
  if (!ids.length) return
  const more = ids.length > 1 ? `(立てたスレッド ${ids.length - 1} 本も)` : ''
  toast.info(`「${thread.title}」をアーカイブしました${more}`, {
    label: '元に戻す',
    run: (toastId) => {
      restoreThreads(ids)
      toast.remove(toastId)
    }
  })
}
