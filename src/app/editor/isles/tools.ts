import { openIsle } from '@open-pencil/core'

import type { EditorStore } from '@/app/editor/session'

/**
 * Tells an agent listing a page's isles which one the person has open there. Core cannot, since
 * the open isle is a pane's own and no part of the document.
 */
export function withOpenIsland(
  store: EditorStore,
  pageId: string | undefined,
  toolName: string,
  result: unknown
): unknown {
  const { state } = store
  if (toolName !== 'list_islands' || !result || typeof result !== 'object') return result
  if (pageId && pageId !== state.currentPageId) return result
  return { ...result, open: openIsle(state) }
}
