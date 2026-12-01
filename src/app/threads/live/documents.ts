import type { EditorStore } from '@/app/editor/active-store'
import { getTabsSnapshot } from '@/app/tabs/state'

import { threadsRunIn } from './access'
import { threadsDocumentId } from './identity'
import { openedThreadsRoom, type ThreadsRoom } from './room'

/*
 * The open document a thread belongs to, in whichever of this page's tabs has it (fork): the
 * thread list follows the tab in front, but a thread's agent keeps working in its own document
 * after the person switches to another tab, and its calls go there.
 */

/** The tab of the open document `documentId`, if this person directs its agents there. */
export function threadsDocumentStore(documentId: string): EditorStore | undefined {
  for (const tab of getTabsSnapshot()) {
    if (tab.kind !== 'document' || !threadsRunIn(tab.store)) continue
    if (threadsDocumentId(tab.store) === documentId) return tab.store
  }
  return undefined
}

/**
 * The thread `chat` names (the thread's hex, as its agent's MCP session carries it), with its
 * document's threads and the tab that has the document open, or undefined when none does.
 */
export function chatThread(
  chat: string | undefined
): { room: ThreadsRoom; store: EditorStore; threadId: string } | undefined {
  if (!chat) return undefined
  const threadId = `t_${chat}`
  for (const tab of getTabsSnapshot()) {
    if (tab.kind !== 'document' || !threadsRunIn(tab.store)) continue
    const documentId = threadsDocumentId(tab.store)
    const room = documentId ? openedThreadsRoom(documentId) : undefined
    if (room?.thread(threadId)) return { room, store: tab.store, threadId }
  }
  return undefined
}
