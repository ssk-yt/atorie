import { useEventListener } from '@vueuse/core'
import { onScopeDispose } from 'vue'

import { isleOf, openIsle } from '@open-pencil/core'
import type { UndoEntry } from '@open-pencil/scene-graph/undo'

import type { EditorStore } from '@/app/editor/session'

import { growIsle } from './grow'

const SETTLE_MS = 120

/**
 * What an edit made here does to the open isle: it grows over what went past its edge, in the
 * edit's own step, and an undo or redo elsewhere opens the isle it changed. Only steps recorded
 * here count, so a room's other members never write the same growth again.
 */
export function keepIsleWhole(store: EditorStore, active: () => boolean) {
  const { state } = store
  let pressed = false
  let step: UndoEntry | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  /** The top-level layers a replayed step touched. */
  const replayed = new Set<string | null>()

  function settle() {
    clearTimeout(timer)
    if (!step) return
    timer = setTimeout(() => {
      if (pressed || !step) return
      if (store.undo.isRecording) {
        settle()
        return
      }
      const open = openIsle(state)
      const newest = store.undo.peekUndo() === step
      step = undefined
      if (open && active() && newest) growIsle(store, open)
    }, SETTLE_MS)
  }

  function touch(nodeId: string | null) {
    if (nodeId && store.undo.isReplaying && openIsle(state))
      replayed.add(isleOf(store.graph, state.currentPageId, nodeId))
  }

  function showReplayed() {
    const isles = [...replayed]
    replayed.clear()
    const open = openIsle(state)
    if (!open || !active() || isles.length === 0 || isles.includes(open)) return
    state.isleId = isles.find((id) => id !== null) ?? null
  }

  const stops = [
    store.onEditorEvent('history:changed', (change, recorded) => {
      if (change === 'record' || change === 'join') {
        step = recorded
        settle()
      } else if (change === 'undo' || change === 'redo') showReplayed()
    }),
    store.onEditorEvent('node:created', (node) => touch(node.id)),
    store.onEditorEvent('node:updated', (id) => touch(id)),
    store.onEditorEvent('node:deleted', (_id, parentId) => touch(parentId))
  ]
  useEventListener(window, 'pointerdown', () => (pressed = true), { capture: true })
  useEventListener(
    window,
    ['pointerup', 'pointercancel'],
    () => {
      pressed = false
      settle()
    },
    { capture: true }
  )
  onScopeDispose(() => {
    clearTimeout(timer)
    for (const stop of stops) stop()
  })
}
