import { createEventHook, createGlobalState } from '@vueuse/core'
import { computed, ref, watch, type WritableComputedRef } from 'vue'

import type { CommentThread } from '@open-pencil/scene-graph'
import {
  commentAnchor,
  commentTimestamp as now,
  createCommentReply,
  createCommentThread,
  deleteCommentReply,
  deleteCommentThread,
  replyToCommentThread,
  resolveCommentThread
} from '@open-pencil/scene-graph/comments'
import type { Vector } from '@open-pencil/scene-graph/primitives'

import { useCollabIdentity } from '@/app/collab/identity'
import { roomForStore } from '@/app/collab/rooms'
import { useActiveEditorStoreRef } from '@/app/editor/active-store'
import { openIsleAt } from '@/app/editor/isles/shown'
import type { PagePoint } from '@/app/editor/pages/point'
import { presenceOf } from '@/app/presence/registry'
import { appRuntimeConfig } from '@/app/runtime/config'
import { setCommentsOnCanvas } from '@/app/settings/preferences/apply'
import {
  appPreferences,
  updateCommentPreferences,
  type CommentPreferences
} from '@/app/settings/preferences/store'
import { startThreadsFromComment } from '@/app/threads/live/mentions'

import { commentsKeptElsewhere, followDocumentComments } from './document'
import { mentionablePeople } from './mentions/people'

/** A comment preference the list and menus read and change in place. */
function preference<K extends keyof CommentPreferences>(
  key: K
): WritableComputedRef<CommentPreferences[K]> {
  return computed({
    get: () => appPreferences.value.comments[key],
    set: (value) => updateCommentPreferences({ [key]: value })
  })
}

/**
 * The active document's comments and the comment UI's state, one for the whole app: the canvas
 * layer, the sidebar list, menus and shortcuts share it, and it follows whichever tab is active.
 * Changes are document changes but never undo steps, as in Figma.
 *
 * Escape closes things in order: the composer and the card's popover close themselves, and the
 * app's Escape shortcut asks `closeCard` before the editor's Escape leaves the Comment tool.
 */
export const useComments = createGlobalState(() => {
  const identity = useCollabIdentity()
  const storeRef = useActiveEditorStoreRef()

  const activeThreadId = ref<string | null>(null)
  const draft = ref<PagePoint | null>(null)
  /** Deleting asks first; the confirmation dialog listens for which thread. */
  const deleteRequested = createEventHook<string>()
  const listQuery = ref('')
  const showOnCanvas = computed(() => appPreferences.value.comments.showOnCanvas)
  const listShowResolved = preference('showResolved')
  const listOnlyPage = preference('onlyPage')
  const listOnlyMine = preference('onlyMine')
  const listSort = preference('sort')

  // Another document is open: nothing from the last one stays open or half-written.
  const documentComments = followDocumentComments(storeRef, () => {
    activeThreadId.value = null
    draft.value = null
  })
  const { threads, mutate, update, pinPosition } = documentComments

  /**
   * Who writes here: who the document's tab is in its room, such as a Cloud member under their
   * account, or this device's own identity outside one.
   */
  const me = computed(() => {
    const store = storeRef.value
    const own = store ? roomForStore(store)?.identity : undefined
    return { name: own?.name.value ?? identity.name.value, color: own?.color ?? identity.color }
  })

  /**
   * Whether this tab may write comments: anywhere the document keeps them, and where a server
   * keeps them, as it allows, which a guest on a link never is.
   */
  const kept = computed(() => {
    const store = storeRef.value
    return store ? commentsKeptElsewhere.value.get(store) : undefined
  })
  const canComment = computed(() => kept.value?.canComment ?? true)

  /** Whether someone else wrote in the thread since this account read it, where a server keeps. */
  function isUnread(threadId: string): boolean {
    return kept.value?.unread.has(threadId) ?? false
  }

  /** Whether this tab may delete the thread, or a reply of it; anything where the file keeps them. */
  function canDelete(threadId: string, replyId?: string): boolean {
    return kept.value ? kept.value.canDelete(threadId, replyId) : true
  }

  const mentionable = () => mentionablePeople(storeRef.value, kept.value)

  // An open thread is read, including what arrives while it is open.
  watch(
    () => [activeThreadId.value, kept.value] as const,
    ([threadId, current]) => {
      if (threadId && current?.unread.has(threadId)) current.markRead(threadId)
    }
  )

  function startDraft(at: PagePoint) {
    if (!canComment.value) return
    activeThreadId.value = null
    draft.value = at
  }

  function toggleThread(threadId: string) {
    draft.value = null
    activeThreadId.value = activeThreadId.value === threadId ? null : threadId
  }

  /** Close an unsent comment or an open thread; false when neither was open. */
  function closeCard(): boolean {
    const open = draft.value !== null || activeThreadId.value !== null
    draft.value = null
    activeThreadId.value = null
    return open
  }

  function addThread(text: string) {
    const place = draft.value
    const body = text.trim()
    const store = documentComments.store()
    if (!store || !place || !body || !canComment.value) return
    const thread = createCommentThread(store.graph, {
      pageId: place.pageId,
      at: place,
      author: me.value,
      text: body,
      now: now()
    })
    draft.value = null
    activeThreadId.value = thread.id
    mutate((current) => [...current, thread])
    // A comment that names an agent starts its thread (03 §6).
    void startThreadsFromComment(store, thread, {
      id: thread.id,
      text: body,
      author: me.value.name
    })
  }

  /** A dragged pin lands on whatever is under it now, as in Figma. */
  function movePin(threadId: string, at: Vector) {
    const store = documentComments.store()
    if (!store || !canComment.value) return
    update(threadId, (thread) => ({ ...thread, ...commentAnchor(store.graph, thread.pageId, at) }))
  }

  /** The threads mock's own comments, written as other people would have; one with the same ID is replaced. */
  function seedMockThread(thread: CommentThread) {
    if (!appRuntimeConfig.mockThreads) return
    mutate((current) => [...current.filter((t) => t.id !== thread.id), thread])
  }

  function reply(threadId: string, text: string) {
    const body = text.trim()
    if (!body || !canComment.value) return
    const entry = createCommentReply(me.value, body, now())
    update(threadId, (thread) => replyToCommentThread(thread, entry))
    const store = documentComments.store()
    const thread = threads.value.find((candidate) => candidate.id === threadId)
    if (store && thread) void startThreadsFromComment(store, thread, { ...entry, text: body })
  }

  function setResolved(threadId: string, resolved: boolean) {
    if (!canComment.value) return
    update(threadId, (thread) => resolveCommentThread(thread, resolved, now()))
    // A resolved thread leaves the canvas unless resolved comments are shown.
    if (resolved && !listShowResolved.value && activeThreadId.value === threadId) {
      activeThreadId.value = null
    }
  }

  /** Ask before deleting; the confirmation dialog answers with `confirmDelete`. */
  function requestDelete(threadId: string) {
    void deleteRequested.trigger(threadId)
  }

  function confirmDelete(threadId: string) {
    if (!canComment.value) return
    update(threadId, deleteCommentThread)
    if (activeThreadId.value === threadId) activeThreadId.value = null
  }

  function deleteReply(threadId: string, replyId: string) {
    if (!canComment.value) return
    update(threadId, (thread) => deleteCommentReply(thread, replyId))
  }

  /** Show a thread: its page, centered on its pin, with its card open. */
  async function focusThread(threadId: string) {
    const store = documentComments.store()
    const thread = threads.value.find((entry) => entry.id === threadId)
    if (!store || !thread) return
    if (store.state.currentPageId !== thread.pageId && store.graph.getNode(thread.pageId)) {
      await store.switchPage(thread.pageId)
    }
    const at = pinPosition(thread)
    // A pin in another isle opens that one; the view goes to the pin, not to the whole isle.
    const presence = presenceOf(store)
    presence.moving = true
    openIsleAt(store, at)
    presence.moving = false
    store.centerOn(at.x, at.y)
    draft.value = null
    activeThreadId.value = threadId
  }

  function toggleOnCanvas() {
    setCommentsOnCanvas(!showOnCanvas.value)
  }

  return {
    threads,
    activeThreadId,
    draft,
    onDeleteRequested: deleteRequested.on,
    author: computed(() => me.value.name),
    canComment,
    isUnread,
    canDelete,
    mentionable,
    showOnCanvas,
    listQuery,
    listShowResolved,
    listOnlyPage,
    listOnlyMine,
    listSort,
    pinPosition,
    startDraft,
    toggleThread,
    closeCard,
    addThread,
    movePin,
    reply,
    setResolved,
    requestDelete,
    confirmDelete,
    deleteReply,
    focusThread,
    toggleOnCanvas,
    seedMockThread
  }
})
