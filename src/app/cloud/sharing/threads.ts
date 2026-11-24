import { useEventListener } from '@vueuse/core'
import { ref, shallowRef, watchEffect, type Ref } from 'vue'

import { CloudAPIError } from '@open-pencil/cloud/client'
import type { ThreadAccess, ThreadVisibility } from '@open-pencil/cloud/contract'

import { useCollabIdentity } from '@/app/collab/identity'
import type { EditorStore } from '@/app/editor/session'
import { toast } from '@/app/shell/ui'
import { getTabsSnapshot } from '@/app/tabs'
import { IS_BROWSER } from '@/constants'

import { isCloudBinding } from '../documents/status'
import { cloudShareLinkTabs } from '../reports/tabs'
import { cloudShareTarget } from './document'
import { cloudGuestId, shareLinkClient, type CloudShareLink } from './link'
import { viewsCloudDocument } from './viewer'

/*
 * Who reads a Cloud document's threads (fork, docs/06 §2.0, 05 §9.4): its editors always, and
 * whoever only views it once its threads are shown to viewers, guests on its link among them.
 */

/** For each tab that views a Cloud document: whether its threads are shown to this person. */
const viewerThreads = shallowRef<ReadonlyMap<EditorStore, boolean>>(new Map())
/** What each tab was last asked about: its link or its document. */
const asked = new WeakMap<EditorStore, string>()

/** Whether a tab viewing a Cloud document may read its threads. Reactive. */
export function viewerReadsThreads(store: EditorStore): boolean {
  return viewerThreads.value.get(store) === true
}

function setReadable(store: EditorStore, readable: boolean) {
  if (viewerThreads.value.get(store) === readable) return
  viewerThreads.value = new Map(viewerThreads.value).set(store, readable)
}

/** What a guest on a link tells its server, as the link's other requests do. */
export function shareLinkInput(link: CloudShareLink) {
  return { secret: link.secret, guestName: useCollabIdentity().name.value, guestId: cloudGuestId() }
}

/** Asks the document's server whether this person may read its threads. */
async function readsThreads(store: EditorStore): Promise<boolean> {
  const link = cloudShareLinkTabs.value.get(store)
  try {
    if (link) {
      // A guest has no account to ask with: the room's ticket says it.
      const { client } = await shareLinkClient(link)
      await client.getSharedThreadsTicket(link.shareId, shareLinkInput(link))
      return true
    }
    const binding = store.getStorageBinding()
    const target = binding && isCloudBinding(binding) ? cloudShareTarget(binding) : null
    if (!target) return false
    return (await target.client.getThreadAccess(target.documentId)).visible
  } catch (error) {
    if (!(error instanceof CloudAPIError && error.status === 404))
      console.warn('[threads] could not ask who reads the threads:', error)
    return false
  }
}

function keyOf(store: EditorStore): string | null {
  const link = cloudShareLinkTabs.value.get(store)
  if (link) return `link:${link.shareId}`
  const binding = store.getStorageBinding()
  return binding && isCloudBinding(binding) ? `document:${binding.documentId}` : null
}

async function ask(store: EditorStore, key: string) {
  asked.set(store, key)
  const readable = await readsThreads(store)
  // A newer question about the tab, or its closing, made this answer stale.
  if (asked.get(store) === key) setReadable(store, readable)
}

/**
 * Keeps, for every tab viewing a Cloud document, whether its threads are shown to this person:
 * asked when the tab opens it, and again when the app comes back to the front, as after someone
 * showed them to viewers. Returns how to stop.
 */
export function watchViewerThreads(): () => void {
  const stopWatching = watchEffect(() => {
    for (const { store } of getTabsSnapshot()) {
      const key = viewsCloudDocument(store) ? keyOf(store) : null
      if (!key) {
        asked.delete(store)
        continue
      }
      if (asked.get(store) !== key) void ask(store, key)
    }
  })
  const stopListening = IS_BROWSER
    ? useEventListener(window, 'focus', () => {
        for (const { store } of getTabsSnapshot()) {
          const key = asked.get(store)
          if (key && !viewerReadsThreads(store)) void ask(store, key)
        }
      })
    : () => undefined
  return () => {
    stopWatching()
    stopListening()
  }
}

/** The threads room stopped showing a viewer the threads, as when they went to editors only. */
export function viewerLostThreads(store: EditorStore): void {
  if (!viewsCloudDocument(store) || !viewerReadsThreads(store)) return
  setReadable(store, false)
  toast.info('スレッドは、編集できる人だけが見られるようになりました')
}

/**
 * Who reads the shared document's threads, for its share dialog (05 §9.4): `change` lets someone
 * who may edit it show them to viewers or keep them to editors, and says whether it took.
 */
export function useCloudThreadAccess(
  target: Ref<Pick<
    NonNullable<ReturnType<typeof cloudShareTarget>>,
    'client' | 'documentId'
  > | null>
) {
  const access = ref<ThreadAccess | null>(null)

  async function refresh() {
    const current = target.value
    access.value = current
      ? await current.client.getThreadAccess(current.documentId).catch(() => null)
      : null
  }

  async function change(visibility: ThreadVisibility): Promise<boolean> {
    const current = target.value
    if (!current) return false
    try {
      access.value = await current.client.setThreadVisibility(current.documentId, visibility)
      return true
    } catch (error) {
      console.warn('[threads] could not change who reads the threads:', error)
      return false
    }
  }

  return { access, refresh, change }
}
