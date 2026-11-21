import { watchEffect } from 'vue'

import { commentsKeptElsewhere } from '@/app/comments/document'
import type { EditorStore } from '@/app/editor/session'
import { getTabsSnapshot } from '@/app/tabs'

import { cloudShareLinkTabs } from '../reports/tabs'
import { cloudRoomPermissions } from '../rooms/live'

/**
 * Whether the tab shows a Cloud document that is not this person's to work on: one opened from
 * someone's share link, or one whose room lets it only view. Reactive.
 */
export function viewsCloudDocument(store: EditorStore): boolean {
  return cloudShareLinkTabs.value.has(store) || cloudRoomPermissions.value.get(store) === 'view'
}

/**
 * Keeps the Comment tool on a Cloud document shown to view whose server lets this account
 * comment, as Figma's viewers comment; a guest without an account only looks. Returns how to stop.
 */
export function watchViewerComments(): () => void {
  return watchEffect(() => {
    for (const { store } of getTabsSnapshot()) {
      const comments =
        viewsCloudDocument(store) && commentsKeptElsewhere.value.get(store)?.canComment === true
      if (store.state.hostRestrictions.readOnlyComments !== comments)
        store.setHostRestrictions({ readOnlyComments: comments })
    }
  })
}
