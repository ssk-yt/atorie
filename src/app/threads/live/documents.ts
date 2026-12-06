import { parseColor } from '@open-pencil/scene-graph/color'
import type { Color } from '@open-pencil/scene-graph/primitives'

import type { EditorStore } from '@/app/editor/active-store'
import { getTabsSnapshot } from '@/app/tabs/state'
import { MOCK_THREADS } from '@/app/threads/mock/store'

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

/**
 * The editor a thread's MCP session works in, by its chat (the thread's hex): the open document
 * the thread is one of, in front or in another of this page's tabs. Its calls go there without
 * naming a document.
 */
export function threadChatStore(chat: string | undefined): EditorStore | undefined {
  return chatThread(chat)?.store
}

/**
 * The page a thread's MCP session works on, by its chat: the page the thread was started on, while
 * it is still in the document. Its calls go there without naming a page, whatever page the person
 * is looking at.
 */
export function threadChatPage(chat: string | undefined): string | undefined {
  const found = chatThread(chat)
  if (!found) return undefined
  const page = found.room.thread(found.threadId)?.page
  return page && found.store.graph.getNode(page)?.type === 'CANVAS' ? page : undefined
}

/**
 * A thread's agent that switches to another page takes its thread there: its later calls go to
 * that page and its window shows there. The person's own view stays where it is.
 */
export function moveThreadChatPage(chat: string, page: string): void {
  const found = chatThread(chat)
  const record = found?.room.thread(found.threadId)
  if (!found || !record || record.page === page) return
  if (found.store.graph.getNode(page)?.type !== 'CANVAS') return
  found.room.putThread({ ...record, page, updatedAt: new Date().toISOString() })
}

/**
 * The agent a thread's MCP session belongs to, by the chat ID the Companion gives it (the
 * thread's hex), so it shows at work under its own name and color rather than a callsign.
 */
export function threadAgentIdentity(chat: string): { name: string; color: Color } | null {
  const thread = MOCK_THREADS.find((candidate) => candidate.id === `t_${chat}`)
  if (thread) return { name: thread.agent.name, color: parseColor(thread.agent.color) }
  // A thread of a document in another of this page's tabs, not the one in front.
  const found = chatThread(chat)
  const record = found?.room.thread(found.threadId)
  const agent = record ? found?.room.agent(record.agent) : undefined
  return agent ? { name: agent.name, color: parseColor(agent.color) } : null
}
