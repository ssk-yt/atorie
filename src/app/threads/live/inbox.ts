import { useIntervalFn } from '@vueuse/core'
import { watch } from 'vue'

import type { InboxItem as CloudInboxItem } from '@open-pencil/cloud/contract'
import { MINUTE_MS } from '@open-pencil/std/timing'

import { getActiveEditorStoreOrNull, useActiveEditorStoreRef } from '@/app/editor/active-store'
import { inbox, type InboxItem, type InboxKind } from '@/app/threads/mock/inbox'
import { MOCK_THREADS } from '@/app/threads/mock/store'

import { threadsInbox, type ThreadsInboxSource } from './access'
import { toolName } from './display'
import { ageLabel, waitsFor } from './labels'
import { live } from './state'

/*
 * The bell's inbox for real (05 §8, 07 §10 7-11): what this person's Cloud holds for them, comment
 * mentions and replies and thread notices, beside the permission boxes this machine's Companion
 * waits on in the open document.
 */

/** How often the inbox asks Cloud again while the page is open; opening the bell asks at once. */
const POLL_MS = MINUTE_MS
/** How much of a notice's excerpt finds the line it points at in the conversation. */
const QUOTE_LENGTH = 24

const KINDS: Record<CloudInboxItem['kind'], InboxKind> = {
  mention: 'mention',
  reply: 'reply',
  question: 'question',
  complete: 'done',
  continued: 'continued',
  takeover: 'takeover'
}

/** Cloud's items, kept apart from this machine's, so a poll replaces only its own. */
let cloudItems: InboxItem[] = []

function itemOf(item: CloudInboxItem, source: ThreadsInboxSource): InboxItem {
  const here = item.documentId === source.documentId
  const shared = {
    id: item.id,
    kind: KINDS[item.kind],
    from: item.source === 'thread' && item.agent ? item.agent : item.sender.name,
    agent: item.source === 'thread' && !!item.agent,
    document: here ? null : item.documentName,
    documentId: item.documentId,
    where: '',
    text: item.excerpt,
    at: ageLabel(Date.now() - Date.parse(item.createdAt)),
    unread: !item.read
  }
  if (item.source === 'comment')
    return { ...shared, source: 'comment', commentThreadId: item.commentThreadId }
  const title = MOCK_THREADS.find((thread) => thread.id === item.threadId)?.title
  return {
    ...shared,
    source: 'thread',
    where: here ? (title ?? '') : '',
    threadId: item.threadId,
    quote: item.excerpt.slice(0, QUOTE_LENGTH),
    ...(item.runner ? { runner: item.runner } : {})
  }
}

/** The permission boxes this machine waits on in the open document, newest first. */
function permissionItems(): InboxItem[] {
  return [...live.permissions].flatMap(([threadId, open]) =>
    open.map((request) => ({
      id: request.requestId,
      kind: 'permission' as const,
      source: 'local' as const,
      from: MOCK_THREADS.find((thread) => thread.id === threadId)?.agent.name ?? '',
      agent: true,
      document: null,
      where: MOCK_THREADS.find((thread) => thread.id === threadId)?.title ?? '',
      text: waitsFor(toolName(request.toolName)),
      at: ageLabel(0),
      unread: true,
      threadId
    }))
  )
}

function show() {
  inbox.items = [...permissionItems(), ...cloudItems]
}

/** The inbox last asked, which marking items read goes to. */
let source: ThreadsInboxSource | null = null

/**
 * Asks Cloud again for this person's inbox, in the Cloud of the tab's document as it is now: a
 * tab opened before its server signed in, or its document bound, finds it on a later ask.
 */
export async function refreshInbox(): Promise<void> {
  const store = getActiveEditorStoreOrNull()
  const asked = store ? threadsInbox(store) : null
  source = asked
  if (!asked) {
    cloudItems = []
    show()
    return
  }
  try {
    const { items } = await asked.list()
    if (source !== asked) return
    cloudItems = items.map((item) => itemOf(item, asked))
  } catch (error) {
    console.warn('[threads] could not read the inbox:', error)
  }
  show()
}

/** Marks an item read where it is kept: Cloud's notices and comment threads, or nowhere. */
export async function readInboxItem(item: InboxItem): Promise<void> {
  item.unread = false
  if (!source || item.source === 'local') return
  await source
    .read(
      item.source === 'comment' && item.commentThreadId
        ? { commentThreads: [item.commentThreadId] }
        : { notices: [item.id] }
    )
    .catch((error: unknown) => console.warn('[threads] could not mark it read:', error))
}

export async function readAllInbox(): Promise<void> {
  for (const item of inbox.items) item.unread = false
  await source?.read({ all: true }).catch(() => undefined)
}

/** Opens another document an item is about, in its tab. */
export async function openInboxDocument(item: InboxItem): Promise<void> {
  if (item.documentId) await source?.open(item.documentId)
}

let started = false

/** Keeps the bell's inbox in step with Cloud and this machine; the first call starts it. */
export function useLiveInbox(): void {
  if (started) return
  started = true
  const storeRef = useActiveEditorStoreRef()
  // Again when the tab changes, or its Cloud signs in or out.
  watch(
    () => (storeRef.value ? threadsInbox(storeRef.value)?.documentId : null),
    () => void refreshInbox(),
    { immediate: true }
  )
  // A permission box opening or closing shows at once.
  watch(() => [...live.permissions.values()].flat().length, show)
  useIntervalFn(() => void refreshInbox(), POLL_MS)
}
