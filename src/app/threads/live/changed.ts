import type { DocumentChange } from '@open-pencil/core'

import { useCollabIdentity } from '@/app/collab/identity'
import { roomForStore } from '@/app/collab/rooms'
import type { EditorStore } from '@/app/editor/active-store'

import { roomAccountName } from './notices'

/*
 * Who last changed each layer of a document, and when, as this tab saw it: what the conflict box
 * says of a place someone changed after a run (05 §6.3, `Conflict.changedBy` / `changedAt`).
 * It follows a document from the first time a thread's agent edits it.
 */

export interface LayerChange {
  by: string
  at: number
}

const tracked = new WeakMap<EditorStore, Map<string, LayerChange>>()

/** A collaborator's change, written outside every edit here; with no room, an undo is ours. */
function changer(store: EditorStore): string {
  if (store.graph.isWritingOutsideEdits && roomForStore(store)) return '共同編集者'
  return roomAccountName() ?? useCollabIdentity().name.value
}

/** Starts following who changes the document's layers, once per document. */
export function followLayerChanges(store: EditorStore): void {
  if (tracked.has(store)) return
  const changes = new Map<string, LayerChange>()
  tracked.set(store, changes)
  const note = (id: string | null) => {
    if (id) changes.set(id, { by: changer(store), at: Date.now() })
  }
  // The store's emitter goes away with the store, and these listeners with it.
  store.onEditorEvent('node:updated', (id) => note(id))
  store.onEditorEvent('node:deleted', (id, parentId) => {
    note(id)
    note(parentId)
  })
  store.onEditorEvent('node:reordered', (id, parentId) => {
    note(id)
    note(parentId)
  })
}

/** The layers an agent's recorded edit changed are the agent's, not the person's. */
export function noteAgentChange(store: EditorStore, change: DocumentChange, agent: string): void {
  const changes = tracked.get(store)
  if (!changes) return
  const at = Date.now()
  const ids = [
    ...change.created.map((layer) => layer.id),
    ...change.deleted.map((layer) => layer.id),
    ...change.updated.map((update) => update.id),
    ...change.children.after.map((list) => list.id)
  ]
  for (const id of ids) changes.set(id, { by: agent, at })
}

export function lastLayerChange(store: EditorStore, id: string): LayerChange | undefined {
  return tracked.get(store)?.get(id)
}
